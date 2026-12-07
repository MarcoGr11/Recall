// Адаптери Outbound на справжніх PostgreSQL і Redis; /health з реальними залежностями.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/inbound/http/app.js';
import { createLogger } from '../../src/config/logger.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createTokenVerifier } from '../../src/inbound/http/middleware/jwtAuth.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { BullMqJobQueue, createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { TEST_ENV } from '../helpers/app.js';
import { createTestCore } from '../helpers/core.js';
import { createUser, freshSchema, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';

/** @type {import('kysely').Kysely<any>} */
let db;
/** @type {import('ioredis').Redis} */
let redis;
/** @type {BullMqJobQueue} */
let queue;
beforeAll(async () => {
  db = await freshSchema();
  redis = createRedis(TEST_REDIS_URL, () => {});
  await redis.flushdb();
  queue = new BullMqJobQueue(redis);
});
afterAll(async () => {
  await queue.close();
  await redis.quit();
  await db.destroy();
});

describe('PgTransactionManager (Unit of Work)', () => {
  it('commits, rolls back on error and reuses the outer transaction', async () => {
    await truncateAll(db);
    const tm = new PgTransactionManager(db);
    await tm.run(async () => {
      await createUser(tm.executor());
      await tm.run(() => createUser(tm.executor())); // вкладений виклик — та сама транзакція
    });
    await expect(
      tm.run(async () => {
        await createUser(tm.executor());
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await db.selectFrom('users').selectAll().execute()).toHaveLength(2);
    await expect(tm.ping()).resolves.toBeUndefined();
  });
});

describe('BullMqJobQueue', () => {
  it('jobId := idempotency_key: repeated enqueue creates one job with 3 attempts', async () => {
    await queue.enqueue('generation', { jobId: 'a' }, { jobId: 'key-1', requestId: 'r1' });
    await queue.enqueue('generation', { jobId: 'a' }, { jobId: 'key-1', requestId: 'r2' });
    const jobs = await queue.generation.getJobs(['waiting', 'delayed', 'prioritized']);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].opts).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    });
  });

  it('ping fails fast when Redis is unreachable', async () => {
    const dead = createRedis('redis://127.0.0.1:1', () => {}, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    });
    const started = Date.now();
    await expect(new BullMqJobQueue(dead).ping()).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2500);
    dead.disconnect();
  });
});

describe('GET /health with real dependencies', () => {
  it('200 {db: up, queue: up}', async () => {
    const core = createTestCore({
      transactionManager: new PgTransactionManager(db),
      jobQueue: queue,
    });
    const app = await createApp({
      core,
      logger: createLogger({ name: 'test', level: 'silent' }),
      verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
      limiters: createRateLimiters(redis),
      minAppVersion: '1.0.0',
    });
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'up', queue: 'up' });
  });
});
