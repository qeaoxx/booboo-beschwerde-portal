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

/** Name des Zustelldienstes, damit im Postfach erkennbar ist, welches Gerät gemeint ist. */
export function serviceName(endpoint) {
  const { hostname } = new URL(endpoint);
  if (hostname.endsWith('apple.com')) return 'Apple';
  if (hostname.endsWith('mozilla.com')) return 'Firefox';
  if (hostname.endsWith('windows.com')) return 'Windows';
  return 'Android oder Chrome';
}

/**
 * Ein Gerät gehört entweder zum Postfach oder an den Schalter. Was fürs Postfach angemeldet ist,
 * bekommt nie eine Antwort zugestellt: Die ist nur für die Person, die sich beschwert hat.
 */
const RECIPIENTS = `push_subscriptions WHERE audience = ?1
  AND (?1 = 'office' OR endpoint NOT IN (SELECT endpoint FROM push_subscriptions WHERE audience = 'office'))`;

export async function subscriptionsFor(db, audience) {
  const { results } = await db.prepare(
    `SELECT endpoint, audience, p256dh, auth, created_at FROM ${RECIPIENTS} ORDER BY created_at ASC`,
  ).bind(audience).all();
  return results;
}

export async function isOfficeDevice(db, endpoint) {
  return Boolean(await db.prepare(
    "SELECT endpoint FROM push_subscriptions WHERE audience = 'office' AND endpoint = ?",
  ).bind(endpoint).first());
}

/** Liefert, was aus der Nachricht wurde: delivered, gone (Gerät abgemeldet) oder failed (später erneut versuchen). */
async function deliver(db, subscription, message, origin, keys) {
  const service = serviceName(subscription.endpoint);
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
      signal: AbortSignal.timeout(6_000),
    });
    if (response.ok) return { service, outcome: 'delivered' };
    // Gerät abgemeldet oder App gelöscht: Diese Adresse kommt nie wieder.
    if (response.status === 404 || response.status === 410) {
      await removeSubscription(db, subscription.endpoint);
      return { service, outcome: 'gone' };
    }
    throw new Error(`HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  } catch (error) {
    logError('push_delivery_failed', error, { service });
    return { service, outcome: 'failed' };
  }
}

export async function sendTo(db, subscriptions, message, origin) {
  if (!subscriptions.length) return [];
  const keys = await vapidKeys(db);
  return Promise.all(subscriptions.map((subscription) => deliver(db, subscription, message, origin, keys)));
}

const LEASE_MS = 8_000;
const MAX_ATTEMPTS = 8;

async function rememberOutcome(db, audience, results) {
  const failed = results.find((result) => result.outcome !== 'delivered');
  await db.prepare(
    `INSERT INTO portal_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`,
  ).bind(`push_last_${audience}`, JSON.stringify({ at: new Date().toISOString(), ...(failed || results[0]) }), new Date().toISOString()).run();
}

export async function lastOutcome(db, audience) {
  const row = await db.prepare('SELECT setting_value FROM portal_settings WHERE setting_key = ?').bind(`push_last_${audience}`).first();
  return row ? JSON.parse(row.setting_value) : null;
}

/**
 * Stellt alles zu, was noch offen ist. Wer eine Nachricht bearbeitet, reserviert sie kurz; bricht er ab,
 * übernimmt der nächste Aufruf. So geht keine verloren, auch wenn ein Zustelldienst gerade nicht antwortet.
 */
export async function flushOutbox(db, origin) {
  const now = Date.now();
  const { results: rows } = await db.prepare(
    `UPDATE push_outbox SET claimed_at = ?, attempts = attempts + 1
     WHERE id IN (SELECT id FROM push_outbox WHERE claimed_at IS NULL OR claimed_at < ? ORDER BY created_at ASC LIMIT 20)
     RETURNING id, endpoint, audience, message, attempts`,
  ).bind(new Date(now).toISOString(), new Date(now - LEASE_MS).toISOString()).all();
  if (!rows.length) return;

  const keys = await vapidKeys(db);
  const badge = rows.some((row) => row.audience === 'office') ? await countNew(db) : 0;
  const outcomes = { office: [], counter: [] };
  await Promise.all(rows.map(async (row) => {
    const subscription = await db.prepare(
      'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ? AND audience = ?',
    ).bind(row.endpoint, row.audience).first();
    const message = { ...JSON.parse(row.message), badge: row.audience === 'office' ? badge : 1 };
    const result = subscription ? await deliver(db, subscription, message, origin, keys) : null;
    if (result) outcomes[row.audience].push(result);
    if (result?.outcome !== 'failed' || row.attempts >= MAX_ATTEMPTS) {
      await db.prepare('DELETE FROM push_outbox WHERE id = ?').bind(row.id).run();
    }
  }));
  for (const [audience, results] of Object.entries(outcomes)) if (results.length) await rememberOutcome(db, audience, results);
}

async function countNew(db) {
  const row = await db.prepare(
    `SELECT COUNT(*) AS count FROM complaints c LEFT JOIN complaint_state s ON s.complaint_id = c.id
     WHERE c.status = 'new' AND s.deleted_at IS NULL`,
  ).first();
  return Number(row?.count || 0);
}

/** Arbeitet offene Nachrichten im Hintergrund ab, ohne die Antwort aufzuhalten. */
export function flushLater({ env, request, waitUntil }) {
  waitUntil(flushOutbox(env.DB, new URL(request.url).origin).catch((error) => logError('push_flush_failed', error)));
}

/** Legt die Nachricht für jedes angemeldete Gerät bereit und klingelt sofort. Stört nie das Speichern. */
export async function notify(context, audience, message) {
  try {
    await context.env.DB.prepare(
      `INSERT INTO push_outbox (id, endpoint, audience, message, created_at)
       SELECT lower(hex(randomblob(16))), endpoint, audience, ?2, ?3 FROM ${RECIPIENTS}`,
    ).bind(audience, JSON.stringify(message), new Date().toISOString()).run();
    flushLater({ env: context.env, request: context.request, waitUntil: (task) => context.waitUntil(task) });
  } catch (error) {
    logError('push_failed', error, { audience });
  }
}
