// GenerationJobHandler (Generation Worker, §2.8.3): обробка задачі черги generation —
// перевірка даних задачі, бюджету, вилучення тексту PDF, виклик ILlmClient, валідація,
// збереження чернеток. Каркас: задача завершується без повторів (UnrecoverableError).
import { UnrecoverableError } from 'bullmq';
import { requestContext } from '../../config/logger.js';

/**
 * @param {{ core: import('../../composition/createCore.js').Core,
 *   llmClient: import('../../core/ports/index.js').ILlmClient,
 *   logger: import('pino').Logger }} _deps
 * @returns {(job: import('bullmq').Job) => Promise<unknown>}
 */
export const createGenerationJobHandler = (_deps) => (job) =>
  requestContext.run({ requestId: job.data?.requestId ?? job.id }, async () => {
    throw new UnrecoverableError('GenerationJobHandler is not implemented yet');
  });
