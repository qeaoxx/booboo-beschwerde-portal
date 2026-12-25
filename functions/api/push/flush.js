import { json, requireSameOrigin } from '../../../lib/http.js';
import { flushOutbox } from '../../../lib/push.js';
import { ensureSchema } from '../../../lib/schema.js';

/** Stellt liegen gebliebene Nachrichten zu. Verrät nichts über deren Inhalt oder Empfänger. */
export async function onRequestPost({ request, env }) {
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  await ensureSchema(env.DB);
  await flushOutbox(env.DB, new URL(request.url).origin);
  return json({ ok: true });
}
