// MaintenanceJobHandler (Generation Worker, §2.3.2): щохвилини — завершення прострочених
// спроб (результат expiredAttemptIds для JobEventsListener) і повторна постановка задач
// generation_jobs у стані queued, старших за 1 хв; щодоби о 03:00 Europe/Kyiv — видалення
// подій антисписування за строком (SRS-FUN-49). Каркас: лише журнал і порожній результат.
import { requestContext } from '../../config/logger.js';

export const SCHEDULES = /** @type {const} */ ({
  minutely: { id: 'maintenance-minutely', repeat: { every: 60_000 } },
  daily: { id: 'maintenance-daily', repeat: { pattern: '0 3 * * *', tz: 'Europe/Kyiv' } },
});

/**
 * @param {{ core: import('../../composition/createCore.js').Core, logger: import('pino').Logger }} deps
 * @returns {(job: import('bullmq').Job) => Promise<{ expiredAttemptIds: string[] }>}
 */
export const createMaintenanceJobHandler =
  ({ logger }) =>
  (job) =>
    requestContext.run({ requestId: String(job.id) }, async () => {
      logger.debug({ job: job.name }, 'maintenance tick (not implemented yet)');
      return { expiredAttemptIds: [] };
    });
