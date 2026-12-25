import { loadReactions } from '../../../lib/complaints.js';
import { json, requireSameOrigin } from '../../../lib/http.js';
import { notify } from '../../../lib/push.js';
import { ensureSchema } from '../../../lib/schema.js';

const NEWS = {
  accepted: 'Deine Antwort wurde angenommen 💗',
  more: 'Da fehlt noch was 🙄',
};

/** Rückmeldung vom Schalter zu einer Antwort. Wie bei der Statusabfrage genügt die zufällige ID der eigenen Beschwerde. */
export async function onRequestPost(context) {
  const { request, env } = context;
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const body = await request.json().catch(() => null);
  if (typeof body?.id !== 'string' || !Object.hasOwn(NEWS, body.reaction)) return json({ error: 'Ungültige Rückmeldung.' }, 400);
  await ensureSchema(env.DB);

  const row = await env.DB.prepare(
    `SELECT c.id, c.title, s.response_text, s.resolution_text
     FROM complaints c JOIN complaint_state s ON s.complaint_id = c.id
     WHERE c.id = ? AND s.deleted_at IS NULL`,
  ).bind(body.id).first();
  if (!row) return json({ error: 'Beschwerde nicht gefunden.' }, 404);
  if (!row.response_text && !row.resolution_text) return json({ error: 'Auf diese Beschwerde gibt es noch keine Antwort.' }, 409);

  const current = (await loadReactions(env.DB, [row.id])).get(row.id);
  if (current !== body.reaction) {
    await env.DB.prepare(
      `INSERT INTO complaint_events (id, complaint_id, event_type, payload, created_at) VALUES (?, ?, 'reaction', ?, ?)`,
    ).bind(crypto.randomUUID(), row.id, JSON.stringify({ reaction: body.reaction }), new Date().toISOString()).run();
    await notify(context, 'office', { title: NEWS[body.reaction], body: row.title, url: `/#admin/${row.id}`, tag: row.id });
  }
  return json({ reaction: body.reaction });
}
