import { logError } from '../../lib/http.js';
import { ensureSchema } from '../../lib/schema.js';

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

export default {
  async scheduled(controller, env) {
    await ensureSchema(env.DB);
    await retryCleanupJobs(env);
  },
};
