import { json, requireSameOrigin } from '../../../lib/http.js';
import { isOfficeDevice } from '../../../lib/push.js';
import { ensureSchema } from '../../../lib/schema.js';
import { isAdminSession } from '../../../lib/security.js';

/** Meldet alle anderen Geräte vom Postfach ab, etwa eins, das nur kurz geliehen war. */
export async function onRequestPost({ request, env }) {
  if (!(await isAdminSession(request, env))) return json({ error: 'Dashboard-Anmeldung erforderlich.' }, 401);
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const body = await request.json().catch(() => null);
  await ensureSchema(env.DB);
  if (typeof body?.endpoint !== 'string' || !(await isOfficeDevice(env.DB, body.endpoint))) {
    return json({ error: 'Schalte zuerst auf diesem Gerät die Klingel ein.' }, 409);
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM push_outbox WHERE audience = 'office' AND endpoint <> ?").bind(body.endpoint),
    env.DB.prepare("DELETE FROM push_subscriptions WHERE audience = 'office' AND endpoint <> ?").bind(body.endpoint),
  ]);
  return json({ ok: true });
}
