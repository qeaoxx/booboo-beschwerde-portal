import { ensureSchema } from './schema.js';
import { logError } from './http.js';

export function complaintFromRow(row) {
  return {
    id: row.id,
    title: row.title,
    details: row.details,
    category: row.category,
    mood: row.mood,
    status: row.status,
    priority: row.priority,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    heardAt: row.heard_at || null,
    resolvedAt: row.resolved_at || null,
    deletedAt: row.deleted_at || null,
    responseText: row.response_text || '',
    resolutionText: row.resolution_text || '',
    dueAt: row.due_at || null,
    version: Number(row.version || 1),
  };
}

export function parsePayload(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Letzte Rückmeldung je Beschwerde. Eine neue Antwort macht die Rückmeldung zur alten hinfällig. */
export async function loadReactions(db, ids) {
  const reactions = new Map();
  if (!ids.length) return reactions;
  const { results } = await db.prepare(
    `SELECT complaint_id, event_type, payload FROM complaint_events
     WHERE complaint_id IN (${ids.map(() => '?').join(',')}) AND event_type IN ('reaction', 'edited', 'status_changed')
     ORDER BY created_at ASC, rowid ASC`,
  ).bind(...ids).all();
  for (const event of results) {
    const payload = parsePayload(event.payload);
    if (event.event_type === 'reaction') reactions.set(event.complaint_id, payload?.reaction || null);
    else if (payload?.fields?.some((field) => field === 'responseText' || field === 'resolutionText')) reactions.delete(event.complaint_id);
  }
  return reactions;
}

export function attachPhotos(complaints, rows) {
  const byComplaint = new Map(complaints.map((complaint) => [complaint.id, complaint]));
  for (const complaint of complaints) complaint.photos = [];
  for (const row of rows) {
    const complaint = byComplaint.get(row.complaint_id);
    if (!complaint) continue;
    complaint.photos.push({
      id: row.id,
      filename: row.filename,
      contentType: row.content_type,
      size: Number(row.size || 0),
      hasThumbnail: Boolean(row.thumbnail_storage_key),
    });
  }
  return complaints;
}

export async function queueCleanupJob(db, storageKey, kind, error = null) {
  await ensureSchema(db);
  await db.prepare(
    `INSERT INTO cleanup_jobs (storage_key, kind, last_error, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(storage_key) DO UPDATE SET kind = excluded.kind, last_error = excluded.last_error`,
  ).bind(storageKey, kind, error ? String(error).slice(0, 500) : null, new Date().toISOString()).run();
}

export async function deleteKvKeys(env, entries) {
  const results = await Promise.allSettled(entries.map((entry) => env.PHOTOS.delete(entry.key)));
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    const entry = entries[index];
    if (result.status === 'fulfilled') {
      await env.DB.prepare('DELETE FROM cleanup_jobs WHERE storage_key = ?').bind(entry.key).run().catch(() => undefined);
    } else {
      await queueCleanupJob(env.DB, entry.key, entry.kind, result.reason).catch(() => undefined);
      logError('kv_cleanup_failed', result.reason, { storageKey: entry.key, kind: entry.kind });
    }
  }
}

/**
 * Wiederholt nur Fotolöschungen, die jemand im Dashboard bereits endgültig bestätigt hat.
 * Beschwerden werden hier nie gelöscht: Der Papierkorb wird ausschließlich von Hand geleert.
 */
export async function retryCleanupJobs(env) {
  const { results } = await env.DB.prepare(
    'SELECT storage_key, kind FROM cleanup_jobs ORDER BY attempt_count ASC, created_at ASC LIMIT 50',
  ).all();

  for (const job of results) {
    try {
      await env.PHOTOS.delete(job.storage_key);
      await env.DB.prepare('DELETE FROM cleanup_jobs WHERE storage_key = ?').bind(job.storage_key).run();
    } catch (error) {
      await env.DB.prepare(
        `UPDATE cleanup_jobs
         SET attempt_count = attempt_count + 1, last_error = ?, last_attempt_at = ?
         WHERE storage_key = ?`,
      ).bind(String(error?.message || error).slice(0, 500), new Date().toISOString(), job.storage_key).run();
      logError('cleanup_retry_failed', error, { storageKey: job.storage_key, kind: job.kind });
    }
  }
}
