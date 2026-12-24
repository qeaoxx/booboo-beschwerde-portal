import { json, requireSameOrigin } from '../../lib/http.js';
import { AUDIENCES, parseSubscription, removeSubscription, saveSubscription, sendTo, vapidKeys } from '../../lib/push.js';
import { ensureSchema } from '../../lib/schema.js';
import { isAdminSession } from '../../lib/security.js';

const WELCOME = {
  office: { title: 'Das Postfach klingelt ab jetzt hier', body: 'Du erfährst sofort, wenn eine Beschwerde eingeht.', url: '/#admin' },
  counter: { title: 'Der Schalter meldet sich ab jetzt hier', body: 'Du erfährst sofort, wenn deine Beschwerde beantwortet wird.', url: '/#meine' },
};

export async function onRequestGet({ env }) {
  await ensureSchema(env.DB);
  return json({ publicKey: (await vapidKeys(env.DB)).publicKey });
}

export async function onRequestPost({ request, env }) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const body = await request.json().catch(() => null);
  const subscription = parseSubscription(body?.subscription);
  if (!subscription || !AUDIENCES.has(body.audience)) return json({ error: 'Dieses Gerät lässt sich nicht anmelden.' }, 400);
  if (body.audience === 'office' && !(await isAdminSession(request, env))) return json({ error: 'Dashboard-Anmeldung erforderlich.' }, 401);
  await ensureSchema(env.DB);
  await saveSubscription(env.DB, body.audience, subscription);
  if (body.quiet) return json({ ok: true });

  const delivered = await sendTo(env.DB, [subscription], { ...WELCOME[body.audience], tag: 'willkommen' }, new URL(request.url).origin);
  if (delivered) return json({ ok: true });
  await removeSubscription(env.DB, subscription.endpoint, body.audience);
  return json({ error: 'Die Probe-Nachricht kam nicht durch. Bitte versuch es noch einmal.' }, 502);
}

export async function onRequestDelete({ request, env }) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const body = await request.json().catch(() => null);
  if (typeof body?.endpoint !== 'string' || (body.audience && !AUDIENCES.has(body.audience))) return json({ error: 'Ungültige Anfrage.' }, 400);
  await ensureSchema(env.DB);
  await removeSubscription(env.DB, body.endpoint, body.audience || null);
  return json({ ok: true });
}
