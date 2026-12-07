// BullMqJobQueue (табл. 2.11, ADR-001): постановка задач з jobId := idempotency_key,
// attempts = 3, експоненційна затримка 5 с.
/** @typedef {import('../../core/ports/index.js').IJobQueue} IJobQueue */
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const QUEUES = /** @type {const} */ ({
  generation: 'generation',
  maintenance: 'maintenance',
});

/**
 * @param {string} url
 * @param {(err: Error) => void} onError журналювання помилок з'єднання (інакше — необроблена подія)
 * @param {import('ioredis').RedisOptions} [options]
 */
export function createRedis(url, onError, options = {}) {
  const redis = new Redis(url, { maxRetriesPerRequest: null, ...options }); // вимога BullMQ
  redis.on('error', onError);
  return redis;
}

/** @implements {IJobQueue} */
export class BullMqJobQueue {
  /**
   * @param {import('ioredis').Redis} connection
   * @param {{ backoffDelayMs?: number }} [options] затримка зменшується в тестах (ADR-001)
   */
  constructor(connection, { backoffDelayMs = 5000 } = {}) {
    this.connection = connection;
    this.generation = new Queue(QUEUES.generation, { connection });
    this.generation.on('error', () => {}); // помилки з'єднання журналює обробник createRedis
    this.backoffDelayMs = backoffDelayMs;
  }

  /** @type {import('../../core/ports/index.js').IJobQueue['enqueue']} */
  async enqueue(name, data, { jobId, requestId }) {
    await this.generation.add(
      name,
      { ...data, requestId },
      {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: this.backoffDelayMs },
        removeOnComplete: 1000,
        removeOnFail: false, // стан failed — dead-letter queue
      },
    );
  }

  /** Відповідь за ≤ 2 с, щоб healthcheck не зависав за недоступності Redis. */
  async ping() {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('redis ping timeout')), 2000);
    });
    try {
      await Promise.race([this.connection.ping(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  close() {
    return this.generation.close();
  }
}
