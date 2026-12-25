import { json, requireSameOrigin } from '../../../lib/http.js';
import { sendTo, subscriptionsFor } from '../../../lib/push.js';
import { ensureSchema } from '../../../lib/schema.js';
import { isAdminSession } from '../../../lib/security.js';

/** Probeklingeln auf allen Geräten, die neue Beschwerden melden sollen. */
export async function onRequestPost({ request, env }) {
  if (!(await isAdminSession(request, env))) return json({ error: 'Dashboard-Anmeldung erforderlich.' }, 401);
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  await ensureSchema(env.DB);
  const subscriptions = await subscriptionsFor(env.DB, 'office');
  const results = await sendTo(env.DB, subscriptions, {
    title: 'Ding! Probeklingeln', body: 'So meldet sich das Postfach bei einer neuen Beschwerde.', url: '/#admin', tag: 'probe',
  }, new URL(request.url).origin);
  return json({ results });
}
