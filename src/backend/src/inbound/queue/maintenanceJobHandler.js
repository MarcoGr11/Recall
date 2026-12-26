// MaintenanceJobHandler (Generation Worker, §2.3.2): щохвилини — завершення прострочених
// спроб за §2.8.1 з причиною timer (SRS-FUN-15) і узгодження незавершених generation_jobs з
// чергою (ADR-001, BR-19); результат expiredAttemptIds і deadGenerationJobs передає
// JobEventsListener у ProgressPublisher процесу Backend API.
// Щодоби о 03:00 (Europe/Kyiv) — видалення подій антисписування mock_test за строком
// зберігання (SRS-FUN-49; агрегати спроб зберігаються) і остаточне очищення курсів, видалених
// понад 30 днів тому (SRS-FUN-66).
import { requestContext } from '../../config/logger.js';

export const SCHEDULES = /** @type {const} */ ({
  minutely: { id: 'maintenance-minutely', repeat: { every: 60_000 } },
  daily: { id: 'maintenance-daily', repeat: { pattern: '0 3 * * *', tz: 'Europe/Kyiv' } },
});

/**
 * @param {{ core: import('../../composition/createCore.js').Core, logger: import('pino').Logger }} deps
 * @returns {(job: import('bullmq').Job) => Promise<{ expiredAttemptIds: string[], requeuedJobs?: number,
 *   deadGenerationJobs?: string[], purgedEvents?: number,
 *   purgedCourses?: number }>}
 */
export const createMaintenanceJobHandler =
  ({ core, logger }) =>
  (job) =>
    requestContext.run({ requestId: String(job.id) }, async () => {
      if (job.name === SCHEDULES.daily.id) {
        const purgedEvents = await core.monitoring.antiCheatEventService.purgeExpired();
        logger.info({ count: purgedEvents }, 'expired anti-cheating events deleted');
        const purgedCourses = await core.courses.courseService.purgeDeleted();
        logger.info({ count: purgedCourses }, 'deleted courses purged');
        return { expiredAttemptIds: [], purgedEvents, purgedCourses };
      }
      if (job.name !== SCHEDULES.minutely.id) return { expiredAttemptIds: [] };
      const expiredAttemptIds = await core.testing.attemptService.expireOverdue();
      if (expiredAttemptIds.length)
        logger.info({ count: expiredAttemptIds.length }, 'overdue attempts expired');
      const { requeued, dead } = await core.generation.generationJobService.reconcile();
      if (requeued) logger.info({ count: requeued }, 'unfinished generation jobs re-enqueued');
      if (dead.length) logger.warn({ count: dead.length }, 'lost generation jobs marked dead');
      return { expiredAttemptIds, requeuedJobs: requeued, deadGenerationJobs: dead };
    });
