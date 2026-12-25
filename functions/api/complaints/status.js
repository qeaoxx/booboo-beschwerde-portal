import { loadReactions } from '../../../lib/complaints.js';
import { json, requireSameOrigin } from '../../../lib/http.js';
import { flushLater } from '../../../lib/push.js';
import { ensureSchema } from '../../../lib/schema.js';

const MAX_IDS = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Sagt der Person, die eine Beschwerde eingereicht hat, was daraus geworden ist.
 * Antwortet nur zu den zufälligen IDs, die beim Einreichen auf ihrem Gerät geblieben sind –
 * ohne Dashboard-Passwort lässt sich das Postfach also weiterhin nicht auflisten.
 */
export async function onRequestPost(context) {
  const { request, env } = context;
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.ids)) return json({ error: 'Ungültige Anfrage.' }, 400);
  const ids = [...new Set(body.ids.filter((id) => typeof id === 'string' && UUID.test(id)))].slice(0, MAX_IDS);
  if (!ids.length) return json({ complaints: [] });

  await ensureSchema(env.DB);
  flushLater({ env, request, waitUntil: (task) => context.waitUntil(task) });
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.title, c.category, c.mood, c.status, c.created_at, s.response_text, s.resolution_text
     FROM complaints c
     LEFT JOIN complaint_state s ON s.complaint_id = c.id
     WHERE s.deleted_at IS NULL AND c.id IN (${ids.map(() => '?').join(',')})
     ORDER BY c.created_at DESC, c.id ASC`,
  ).bind(...ids).all();

  const reactions = await loadReactions(env.DB, results.map((row) => row.id));
  return json({
    complaints: results.map((row) => ({
      id: row.id,
      title: row.title,
      category: row.category,
      mood: row.mood,
      status: row.status,
      createdAt: row.created_at,
      responseText: row.response_text || '',
      resolutionText: row.resolution_text || '',
      reaction: reactions.get(row.id) || null,
    })),
  });
}
