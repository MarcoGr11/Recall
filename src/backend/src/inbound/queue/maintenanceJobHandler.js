// MaintenanceJobHandler (Generation Worker, §2.3.2): щохвилини — завершення прострочених
// спроб за §2.8.1 з причиною timer (SRS-FUN-15) і повторна постановка задач generation_jobs у
// стані queued, старших за 1 хв (узгодження PostgreSQL і Redis, ADR-001); результат
// expiredAttemptIds передає JobEventsListener у ProgressPublisher процесу Backend API.
// Щодобове видалення подій антисписування (SRS-FUN-49) — наступні зрізи.
import { requestContext } from '../../config/logger.js';

export const SCHEDULES = /** @type {const} */ ({
  minutely: { id: 'maintenance-minutely', repeat: { every: 60_000 } },
  daily: { id: 'maintenance-daily', repeat: { pattern: '0 3 * * *', tz: 'Europe/Kyiv' } },
});

/**
 * @param {{ core: import('../../composition/createCore.js').Core, logger: import('pino').Logger }} deps
 * @returns {(job: import('bullmq').Job) => Promise<{ expiredAttemptIds: string[], requeuedJobs?: number }>}
 */
export const createMaintenanceJobHandler =
  ({ core, logger }) =>
  (job) =>
    requestContext.run({ requestId: String(job.id) }, async () => {
      if (job.name !== SCHEDULES.minutely.id) return { expiredAttemptIds: [] };
      const expiredAttemptIds = await core.testing.attemptService.expireOverdue();
      if (expiredAttemptIds.length)
        logger.info({ count: expiredAttemptIds.length }, 'overdue attempts expired');
      const requeuedJobs = await core.generation.generationJobService.requeueStale();
      if (requeuedJobs) logger.info({ count: requeuedJobs }, 'queued generation jobs re-enqueued');
      return { expiredAttemptIds, requeuedJobs };
    });
