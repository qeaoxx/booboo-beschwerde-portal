import { json, requireSameOrigin } from '../../lib/http.js';
import { AUDIENCES, isOfficeDevice, lastOutcome, parseSubscription, removeSubscription, saveSubscription, sendTo, serviceName, subscriptionsFor, vapidKeys } from '../../lib/push.js';
import { ensureSchema } from '../../lib/schema.js';
import { isAdminSession } from '../../lib/security.js';

const WELCOME = {
  office: { title: 'Das Postfach klingelt ab jetzt hier', body: 'Du erfährst sofort, wenn eine Beschwerde eingeht.', url: '/#admin' },
  counter: { title: 'Der Schalter meldet sich ab jetzt hier', body: 'Du erfährst sofort, wenn deine Beschwerde beantwortet wird.', url: '/#meine' },
};

export async function onRequestGet({ request, env }) {
  await ensureSchema(env.DB);
  const { publicKey } = await vapidKeys(env.DB);
  if (!(await isAdminSession(request, env))) return json({ publicKey });
  const area = async (audience) => ({
    devices: (await subscriptionsFor(env.DB, audience)).map((item) => ({ service: serviceName(item.endpoint), since: item.created_at })),
    last: await lastOutcome(env.DB, audience),
  });
  const [office, counter] = await Promise.all([area('office'), area('counter')]);
  return json({ publicKey, office, counter });
}

export async function onRequestPost({ request, env }) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const body = await request.json().catch(() => null);
  const subscription = parseSubscription(body?.subscription);
  if (!subscription || !AUDIENCES.has(body.audience)) return json({ error: 'Dieses Gerät lässt sich nicht anmelden.' }, 400);
  if (body.audience === 'office' && !(await isAdminSession(request, env))) return json({ error: 'Dashboard-Anmeldung erforderlich.' }, 401);
  await ensureSchema(env.DB);
  if (body.audience === 'counter' && await isOfficeDevice(env.DB, subscription.endpoint)) {
    return json({ error: 'Dieses Gerät klingelt schon fürs Postfach. Antworten klingeln nur bei der Person, die sich beschwert.', code: 'office_device' }, 409);
  }
  await saveSubscription(env.DB, body.audience, subscription);
  if (body.audience === 'office') await removeSubscription(env.DB, subscription.endpoint, 'counter');
  if (body.quiet) return json({ ok: true });

  const [result] = await sendTo(env.DB, [subscription], { ...WELCOME[body.audience], tag: 'willkommen' }, new URL(request.url).origin);
  if (result.outcome === 'delivered') return json({ ok: true });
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
