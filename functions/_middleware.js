import { applySecurityHeaders, html, json, logError, requestId, requireSameOrigin } from '../lib/http.js';
import { loginPage } from '../lib/login-page.js';
import {
  ADMIN_COOKIE,
  PORTAL_COOKIE,
  PORTAL_SESSION_SECONDS,
  checkLoginRateLimit,
  clearLoginFailures,
  clearSessionCookie,
  createSessionCookie,
  isPortalSession,
  passwordMatches,
  recordLoginFailure,
  shouldRenewPortalSession,
} from '../lib/security.js';

// Gestaltung ohne private Inhalte: wird auch für die Anmeldeseite und das App-Symbol gebraucht.
const PUBLIC_ASSETS = /^\/(?:fonts\/[\w.-]+|icons\/[\w.-]+|art\/[\w.-]+|styles\.css|gate\.js|favicon\.svg|manifest\.webmanifest|robots\.txt)$/;

function assetCacheControl(pathname) {
  if (pathname.startsWith('/fonts/')) return 'public, max-age=31536000, immutable';
  // Immer nachfragen, aber unverändert nicht erneut laden: so passen HTML, CSS und Skripte stets zusammen.
  if (/\.(?:css|js|svg|png|webmanifest)$/.test(pathname)) return 'private, no-cache';
  return 'private, no-store';
}

function secured(response, options) {
  return applySecurityHeaders(response, options);
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const password = env.BOOBOO_PORTAL_PASSWORD;
  if (!password) return secured(html('Das Portal ist noch nicht eingerichtet.', 503));

  const signedIn = await isPortalSession(request, env);

  if (url.pathname === '/login') {
    if (request.method === 'POST') {
      const originError = requireSameOrigin(request);
      if (originError) return secured(originError);

      const rate = await checkLoginRateLimit(env.PHOTOS, request, password, 'portal-login');
      if (!rate.allowed) {
        return secured(html(loginPage({ error: 'Zu viele falsche Versuche. Der Zugang ist kurz gesperrt.', lockedSeconds: rate.retryAfter }), 429, {
          'Retry-After': String(rate.retryAfter),
        }));
      }

      const form = await request.formData().catch(() => null);
      const candidate = form?.get('password');
      if (!(await passwordMatches(candidate, password))) {
        const failed = await recordLoginFailure(env.PHOTOS, rate.key, rate.failures);
        const lockedSeconds = failed.lockedUntil > Date.now() ? Math.ceil((failed.lockedUntil - Date.now()) / 1000) : 0;
        return secured(html(loginPage({
          error: lockedSeconds ? 'Zu viele falsche Versuche. Der Zugang ist kurz gesperrt.' : 'Das Passwort stimmt nicht. Versuch es bitte erneut.',
          lockedSeconds,
        }), lockedSeconds ? 429 : 401, lockedSeconds ? { 'Retry-After': String(lockedSeconds) } : {}));
      }

      await clearLoginFailures(env.PHOTOS, rate.key);
      const cookie = await createSessionCookie(PORTAL_COOKIE, password, 'portal', PORTAL_SESSION_SECONDS);
      return secured(new Response(null, {
        status: 303,
        headers: { Location: '/', 'Set-Cookie': cookie },
      }));
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') return secured(json({ error: 'Methode nicht erlaubt.' }, 405, { Allow: 'GET, HEAD, POST' }));
    if (signedIn) return secured(Response.redirect(new URL('/', request.url), 303));
    return secured(html(loginPage()));
  }

  if (url.pathname === '/logout' && request.method === 'POST') {
    const originError = requireSameOrigin(request);
    if (originError) return secured(originError);
    const headers = new Headers({ Location: '/login' });
    headers.append('Set-Cookie', clearSessionCookie(PORTAL_COOKIE));
    headers.append('Set-Cookie', clearSessionCookie(ADMIN_COOKIE));
    return secured(new Response(null, { status: 303, headers }));
  }

  if (PUBLIC_ASSETS.test(url.pathname) && (request.method === 'GET' || request.method === 'HEAD')) {
    const asset = await context.next();
    // Pages beantwortet unbekannte Pfade mit der Startseite – die bleibt hinter dem Passwort.
    if (signedIn || !(asset.headers.get('Content-Type') || '').includes('text/html')) {
      return secured(asset, { cacheControl: assetCacheControl(url.pathname) });
    }
  }

  if (!signedIn) {
    if (url.pathname.startsWith('/api/')) {
      return secured(json({ error: 'Deine Anmeldung ist abgelaufen. Bitte melde dich neu an.', code: 'portal_session' }, 401));
    }
    return secured(Response.redirect(new URL('/login', request.url), 303));
  }

  const isApi = url.pathname.startsWith('/api/');
  try {
    const response = secured(await context.next(), { cacheControl: isApi ? 'private, no-store' : assetCacheControl(url.pathname) });
    // Wer das Portal benutzt, bleibt angemeldet. Nur beim Seitenaufruf, damit keine späte Antwort ein Abmelden aufhebt.
    if (url.pathname === '/' && request.method === 'GET' && shouldRenewPortalSession(request)) {
      response.headers.append('Set-Cookie', await createSessionCookie(PORTAL_COOKIE, password, 'portal', PORTAL_SESSION_SECONDS));
    }
    return response;
  } catch (error) {
    logError('unhandled_request_error', error, { requestId: requestId(request), path: url.pathname });
    const message = 'Da ist etwas schiefgelaufen. Bitte versuch es gleich noch einmal.';
    return secured(isApi ? json({ error: message }, 500) : html(message, 500));
  }
}
