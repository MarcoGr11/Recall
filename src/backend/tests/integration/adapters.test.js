// Адаптери Outbound на справжніх PostgreSQL і Redis; /health з реальними залежностями.
import { once } from 'node:events';
import { createServer } from 'node:net';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/inbound/http/app.js';
import { createLogger } from '../../src/config/logger.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createTokenVerifier } from '../../src/inbound/http/middleware/jwtAuth.js';
import { createDb, DB_TIMEOUTS } from '../../src/outbound/db/kysely.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { BullMqJobQueue, createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { createTestCore } from '../helpers/core.js';
import { createUser, freshSchema, TEST_DB, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';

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
      backoff: { type: 'generation', delay: 5000 },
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

/** TCP-сервер, що приймає з'єднання і ніколи не відповідає (PostgreSQL на паузі). */
async function silentServer() {
  /** @type {import('node:net').Socket[]} */ const sockets = [];
  const server = createServer((s) => sockets.push(s)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    url: `postgres://recall_app@127.0.0.1:${port}/recall_test`,
    close: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

describe('PostgreSQL pool resilience (BR-29, BR-30, SRS-NFR-OBS-02)', () => {
  it('a server-side termination of an idle connection is logged, the process lives on', async () => {
    /** @type {Error[]} */ const errors = [];
    const app = createDb({ connectionString: TEST_DB.app, max: 1, onError: (e) => errors.push(e) });
    const { rows } = await sql`select pg_backend_pid() as pid`.execute(app);
    const killer = new pg.Client({ connectionString: TEST_DB.app });
    await killer.connect();
    await killer.query('select pg_terminate_backend($1)', [/** @type {any} */ (rows[0]).pid]);
    await killer.end();
    await expect.poll(() => errors.length).toBe(1);
    expect(errors[0]).toMatchObject({ code: '57P01' });
    // Пул замінює розірване з'єднання.
    expect((await sql`select 1 as one`.execute(app)).rows).toEqual([{ one: 1 }]);
    await app.destroy();
  });

  it('the default pool settings carry the statement timeout', async () => {
    const { rows } = await sql`show statement_timeout`.execute(db);
    expect(rows).toEqual([{ statement_timeout: `${DB_TIMEOUTS.statement_timeout / 1000}s` }]);
  });

  it('statement_timeout cancels a long statement (57014)', async () => {
    const app = createDb({
      connectionString: TEST_DB.app,
      max: 1,
      timeouts: { statement_timeout: 200 },
    });
    await expect(sql`select pg_sleep(2)`.execute(app)).rejects.toMatchObject({ code: '57014' });
    await app.destroy();
  });

  it('query_timeout and connectionTimeoutMillis bound waiting for a silent server', async () => {
    const silent = await silentServer();
    const app = createDb({
      connectionString: silent.url,
      max: 1,
      timeouts: { connectionTimeoutMillis: 200 },
    });
    const started = Date.now();
    await expect(sql`select 1`.execute(app)).rejects.toThrow(/timeout/i);
    expect(Date.now() - started).toBeLessThan(2000);
    await app.destroy();
    silent.close();

    const slow = createDb({
      connectionString: TEST_DB.app,
      max: 1,
      timeouts: { statement_timeout: 0, query_timeout: 200 },
    });
    await expect(sql`select pg_sleep(2)`.execute(slow)).rejects.toThrow('Query read timeout');
    await slow.destroy();
  });

  it('GET /health answers 503 within the health timeout when PostgreSQL does not respond', async () => {
    const silent = await silentServer();
    const hung = createDb({ connectionString: silent.url, max: 1 });
    const core = createTestCore({
      transactionManager: new PgTransactionManager(hung),
      jobQueue: queue,
    });
    const app = await createApp({
      core,
      logger: createLogger({ name: 'test', level: 'silent' }),
      verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
      limiters: createRateLimiters(redis),
      minAppVersion: '1.0.0',
    });
    const started = Date.now();
    const res = await request(app).get('/health');
    expect(Date.now() - started).toBeLessThan(2500);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'unavailable', db: 'down', queue: 'up' });
    silent.close();
    await hung.destroy().catch(() => {});
  });
});
