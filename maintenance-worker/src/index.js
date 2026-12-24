import { retryCleanupJobs } from '../../lib/complaints.js';
import { ensureSchema } from '../../lib/schema.js';

export default {
  async scheduled(controller, env) {
    await ensureSchema(env.DB);
    await retryCleanupJobs(env);
  },
};
