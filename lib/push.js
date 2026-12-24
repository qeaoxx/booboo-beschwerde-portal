import { logError } from './http.js';

/** office = Postfach (neue Beschwerden), counter = Schalter (Antworten und Stempel). */
export const AUDIENCES = new Set(['office', 'counter']);
const MAX_DEVICES = 12;
const FOUR_WEEKS = 60 * 60 * 24 * 28;
const PUSH_HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)google\.com$/, /\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

const encoder = new TextEncoder();
const P256 = { name: 'ECDH', namedCurve: 'P-256' };

export function toBase64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function fromBase64url(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
}

function concat(...parts) {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

async function hkdf(secret, salt, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Verschlüsselt nach RFC 8291: Der Zustelldienst von Apple oder Google kann den Text nicht lesen. */
export async function encryptPayload({ p256dh, auth }, text, { salt, keys } = {}) {
  const receiver = fromBase64url(p256dh);
  const nonceSalt = salt || crypto.getRandomValues(new Uint8Array(16));
  const pair = keys || await crypto.subtle.generateKey(P256, true, ['deriveBits']);
  const sender = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const receiverKey = await crypto.subtle.importKey('raw', receiver, P256, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: receiverKey }, pair.privateKey, 256));
  const secret = await hkdf(shared, fromBase64url(auth), concat(encoder.encode('WebPush: info\0'), receiver, sender), 32);
  const contentKey = await hkdf(secret, nonceSalt, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const iv = await hkdf(secret, nonceSalt, encoder.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, concat(encoder.encode(text), Uint8Array.of(2))));
  return concat(nonceSalt, Uint8Array.of(0, 0, 16, 0, sender.length), sender, cipher);
}

/** Das Schlüsselpaar des Portals entsteht beim ersten Gebrauch und bleibt danach dasselbe. */
export async function vapidKeys(db) {
  const read = async () => {
    const row = await db.prepare(`SELECT setting_value FROM portal_settings WHERE setting_key = 'vapid_keys'`).first();
    return row ? JSON.parse(row.setting_value) : null;
  };
  const existing = await read();
  if (existing) return existing;
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const keys = {
    publicKey: toBase64url(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
  await db.prepare(
    `INSERT OR IGNORE INTO portal_settings (setting_key, setting_value, updated_at) VALUES ('vapid_keys', ?, ?)`,
  ).bind(JSON.stringify(keys), new Date().toISOString()).run();
  return read();
}

async function vapidHeader(endpoint, origin, keys) {
  const part = (value) => toBase64url(encoder.encode(JSON.stringify(value)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: origin,
  })}`;
  const key = await crypto.subtle.importKey('jwk', keys.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned));
  return `vapid t=${unsigned}.${toBase64url(signature)}, k=${keys.publicKey}`;
}

/** Nimmt nur echte Zustelldienste an, damit das Portal nie fremde Adressen aufruft. */
export function parseSubscription(value) {
  try {
    const url = new URL(value.endpoint);
    if (url.protocol !== 'https:' || url.port || value.endpoint.length > 1000 || !PUSH_HOSTS.some((host) => host.test(url.hostname))) return null;
    const { p256dh, auth } = value.keys;
    const point = fromBase64url(p256dh);
    if (point.length !== 65 || point[0] !== 4 || fromBase64url(auth).length !== 16) return null;
    return { endpoint: url.href, p256dh, auth };
  } catch {
    return null;
  }
}

export async function saveSubscription(db, audience, { endpoint, p256dh, auth }) {
  await db.batch([
    db.prepare(
      `INSERT INTO push_subscriptions (endpoint, audience, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint, audience) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at`,
    ).bind(endpoint, audience, p256dh, auth, new Date().toISOString()),
    db.prepare(
      `DELETE FROM push_subscriptions WHERE audience = ?1 AND endpoint NOT IN
       (SELECT endpoint FROM push_subscriptions WHERE audience = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_DEVICES})`,
    ).bind(audience),
  ]);
}

export async function removeSubscription(db, endpoint, audience = null) {
  const sql = 'DELETE FROM push_subscriptions WHERE endpoint = ?';
  await (audience ? db.prepare(`${sql} AND audience = ?`).bind(endpoint, audience) : db.prepare(sql).bind(endpoint)).run();
}

async function deliver(db, subscription, message, origin, keys) {
  try {
    const response = await fetch(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidHeader(subscription.endpoint, origin, keys),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(FOUR_WEEKS),
        Urgency: 'high',
      },
      body: await encryptPayload(subscription, JSON.stringify(message)),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return true;
    // Gerät abgemeldet oder App gelöscht: Diese Adresse kommt nie wieder.
    if (response.status === 404 || response.status === 410) await removeSubscription(db, subscription.endpoint);
    else throw new Error(`HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  } catch (error) {
    logError('push_delivery_failed', error, { host: new URL(subscription.endpoint).hostname });
  }
  return false;
}

export async function sendTo(db, subscriptions, message, origin) {
  if (!subscriptions.length) return 0;
  const keys = await vapidKeys(db);
  const results = await Promise.all(subscriptions.map((subscription) => deliver(db, subscription, message, origin, keys)));
  return results.filter(Boolean).length;
}

async function countNew(db) {
  const row = await db.prepare(
    `SELECT COUNT(*) AS count FROM complaints c LEFT JOIN complaint_state s ON s.complaint_id = c.id
     WHERE c.status = 'new' AND s.deleted_at IS NULL`,
  ).first();
  return Number(row?.count || 0);
}

/** Läuft nach der Antwort weiter und darf das Speichern einer Beschwerde nie stören. */
export function notify(context, audience, message) {
  const { env, request } = context;
  context.waitUntil((async () => {
    try {
      const { results } = await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE audience = ?').bind(audience).all();
      if (!results.length) return;
      await sendTo(env.DB, results, { ...message, badge: audience === 'office' ? await countNew(env.DB) : 1 }, new URL(request.url).origin);
    } catch (error) {
      logError('push_failed', error, { audience });
    }
  })());
}
