// GenerationJobHandler (Generation Worker, табл. 2.11): валідація даних задачі BullMQ і передача
// в GenerationJobService (алгоритм §2.8.3). Повторювана помилка → Error з delayMs (backoff
// generation), неповторювана або вичерпано спроби → UnrecoverableError (стан dead, DLQ).
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import { requestContext } from '../../config/logger.js';

const data = z.object({ generationJobId: z.uuid() });

/**
 * @param {{ core: import('../../composition/createCore.js').Core,
 *   logger: import('pino').Logger }} deps
 * @returns {(job: import('bullmq').Job) => Promise<{ generationJobId: string, outcome: string }>}
 */
export const createGenerationJobHandler =
  ({ core, logger }) =>
  (job) =>
    requestContext.run({ requestId: job.data?.requestId ?? job.id }, async () => {
      const parsed = data.safeParse(job.data);
      if (!parsed.success) throw new UnrecoverableError('invalid job data');
      const { generationJobId } = parsed.data;
      const r = await core.generation.generationJobService.process({
        generationJobId,
        attemptsMade: job.attemptsMade,
      });
      if (r.outcome === 'retry') {
        logger.warn({ generationJobId, reason: r.reason, delayMs: r.delayMs }, 'generation retry');
        throw Object.assign(new Error(r.reason), { delayMs: r.delayMs });
      }
      if (r.outcome === 'dead') {
        logger.warn({ generationJobId, reason: r.reason }, 'generation dead');
        throw new UnrecoverableError(r.reason);
      }
      return { generationJobId, outcome: r.outcome };
    });
