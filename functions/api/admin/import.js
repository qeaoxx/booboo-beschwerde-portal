import { json, logError, requireSameOrigin } from '../../../lib/http.js';
import { ensureSchema } from '../../../lib/schema.js';
import { isAdminSession } from '../../../lib/security.js';
import {
  ALLOWED_PRIORITIES, ALLOWED_STATUSES, MAX_PHOTO_BYTES, MAX_THUMBNAIL_BYTES, cleanFilename, cleanText, detectImageType, normalizeOptionalDate,
} from '../../../lib/validation.js';

const ID = /^[\w-]{1,64}$/;
const isFile = (value) => typeof value === 'object' && value !== null && value.size > 0;

function parseRecord(value) {
  let data;
  try { data = JSON.parse(value); } catch { return null; }
  const row = data?.complaint;
  if (!row || !ID.test(row.id || '')) return null;
  const complaint = {
    id: row.id,
    title: cleanText(row.title, 90),
    details: cleanText(row.details, 2500),
    category: cleanText(row.category, 60),
    mood: cleanText(row.mood, 12),
    status: row.status,
    priority: ALLOWED_PRIORITIES.has(row.priority) ? row.priority : null,
    createdAt: normalizeOptionalDate(row.created_at),
  };
  if (!complaint.title || !complaint.details || !complaint.category || !complaint.createdAt || !ALLOWED_STATUSES.has(complaint.status)) return null;
  const date = (candidate) => normalizeOptionalDate(candidate ?? null) ?? null;
  const state = [
    date(row.updated_at) || complaint.createdAt, date(row.heard_at), date(row.resolved_at), date(row.deleted_at),
    cleanText(row.response_text, 2000) || null, cleanText(row.resolution_text, 2000) || null, date(row.due_at),
    Number.isInteger(row.version) && row.version > 0 ? row.version : 1,
  ];
  const events = (Array.isArray(data.events) ? data.events : []).slice(0, 500)
    .filter((event) => ID.test(event?.id || '') && cleanText(event.type, 40) && date(event.createdAt));
  const photos = Array.isArray(data.photos) ? data.photos : [];
  return { complaint, state, events, photos };
}

/**
 * Holt eine einzelne Beschwerde aus einem Backup zurück. Gibt es sie noch (auch im Papierkorb),
 * bleibt der heutige Stand unverändert: Ein altes Backup kann nie etwas Neueres überschreiben.
 */
export async function onRequestPost({ request, env }) {
  if (!(await isAdminSession(request, env))) return json({ error: 'Dashboard-Anmeldung erforderlich.' }, 401);
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  await ensureSchema(env.DB);

  const form = await request.formData().catch(() => null);
  const record = parseRecord(form?.get('record'));
  if (!record) return json({ error: 'Dieser Eintrag im Backup ist unvollständig.' }, 400);
  const { complaint, state, events, photos } = record;
  const exists = () => env.DB.prepare('SELECT id FROM complaints WHERE id = ?').bind(complaint.id).first();
  if (await exists()) return json({ restored: false });

  const files = form.getAll('photos').filter(isFile);
  const thumbnails = form.getAll('thumbnails');
  if (files.length !== photos.length) return json({ error: 'Die Fotos im Backup sind unvollständig.' }, 400);

  const now = new Date().toISOString();
  const uploaded = [];
  const photoStatements = [];
  try {
    for (const [index, file] of files.entries()) {
      const contentType = await detectImageType(file);
      if (!contentType || file.size > MAX_PHOTO_BYTES) return json({ error: `„${cleanFilename(photos[index]?.filename)}“ ist kein lesbares Foto.` }, 400);
    }
    for (const [index, file] of files.entries()) {
      // Neue Foto-IDs: so berührt weder das Speichern noch ein Rückbau je eine vorhandene Datei.
      const photoId = crypto.randomUUID();
      const contentType = await detectImageType(file);
      const createdAt = normalizeOptionalDate(photos[index]?.createdAt ?? null) || complaint.createdAt;
      const key = `complaints/${complaint.id}/${photoId}/original`;
      uploaded.push(key);
      await env.PHOTOS.put(key, file.stream(), { metadata: { complaintId: complaint.id, photoId, kind: 'original', contentType, uploadedAt: now } });
      photoStatements.push(env.DB.prepare(
        `INSERT INTO complaint_photos (id, complaint_id, filename, content_type, size, data, storage_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(photoId, complaint.id, cleanFilename(photos[index]?.filename), contentType, file.size, new Uint8Array(0), key, createdAt));

      const thumbnail = thumbnails[index];
      const thumbnailType = isFile(thumbnail) && thumbnail.size <= MAX_THUMBNAIL_BYTES ? await detectImageType(thumbnail) : null;
      if (thumbnailType) {
        const thumbnailKey = `complaints/${complaint.id}/${photoId}/thumbnail`;
        uploaded.push(thumbnailKey);
        await env.PHOTOS.put(thumbnailKey, thumbnail.stream(), { metadata: { complaintId: complaint.id, photoId, kind: 'thumbnail', contentType: thumbnailType, uploadedAt: now } });
        photoStatements.push(env.DB.prepare(
          'INSERT INTO photo_derivatives (photo_id, thumbnail_storage_key, created_at) VALUES (?, ?, ?)',
        ).bind(photoId, thumbnailKey, createdAt));
      }
    }

    const addEvent = (id, type, payload, createdAt) => env.DB.prepare(
      'INSERT OR IGNORE INTO complaint_events (id, complaint_id, event_type, payload, created_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(id, complaint.id, type, payload, createdAt);
    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO complaints (id, title, details, category, mood, status, priority, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(complaint.id, complaint.title, complaint.details, complaint.category, complaint.mood, complaint.status, complaint.priority, complaint.createdAt),
      env.DB.prepare(
        `INSERT INTO complaint_state
         (complaint_id, updated_at, heard_at, resolved_at, deleted_at, response_text, resolution_text, due_at, version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(complaint.id, ...state),
      ...photoStatements,
      ...events.map((event) => addEvent(event.id, cleanText(event.type, 40), event.payload ? JSON.stringify(event.payload).slice(0, 2000) : null, normalizeOptionalDate(event.createdAt))),
      addEvent(crypto.randomUUID(), 'imported', null, now),
    ]);
  } catch (error) {
    await Promise.allSettled(uploaded.map((key) => env.PHOTOS.delete(key)));
    if (await exists().catch(() => null)) return json({ restored: false });
    logError('backup_import_failed', error, { complaintId: complaint.id });
    return json({ error: `„${complaint.title}“ ließ sich nicht wiederherstellen. Bitte versuch es noch einmal.` }, 500);
  }
  return json({ restored: true }, 201);
}
