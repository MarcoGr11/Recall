// Запуск процесів api і worker (BR-28): справжні точки входу з власним середовищем, GET /health,
// завершення за SIGTERM; JobEventsListener — події справжніх черг BullMQ.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Queue, Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startJobEventsListener } from '../../src/inbound/queue/jobEventsListener.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { TEST_ENV } from '../helpers/app.js';
import { BACKEND_ROOT, freshSchema, TEST_DB, TEST_REDIS_URL } from '../helpers/db.js';

/** @type {import('ioredis').Redis} */ let redis;
let storage = '';

beforeAll(async () => {
  await (await freshSchema()).destroy();
  redis = createRedis(TEST_REDIS_URL, () => {});
  await redis.flushdb();
  storage = await mkdtemp(join(tmpdir(), 'recall-processes-'));
});
afterEach(async () => {
  await redis.flushdb(); // розклад maintenance і задачі процесів
});
afterAll(async () => {
  await redis.quit();
  await rm(storage, { recursive: true });
});

/** Вільний порт. @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (s.address());
      s.close(() => resolve(port));
    });
  });

describe('entry points', () => {
  it.each([
    ['api', TEST_DB.app, 'PORT'],
    ['worker', TEST_DB.worker, 'WORKER_HEALTH_PORT'],
  ])('%s starts, answers GET /health and stops on SIGTERM', async (name, databaseUrl, portVar) => {
    const port = await freePort();
    const child = spawn(process.execPath, [`src/composition/${name}.js`], {
      cwd: BACKEND_ROOT,
      env: {
        ...TEST_ENV,
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        LOG_LEVEL: 'warn',
        DATABASE_URL: databaseUrl,
        REDIS_URL: TEST_REDIS_URL,
        ALLOWED_EMAIL_DOMAINS: 'chnu.edu.ua',
        FILE_STORAGE_DIR: storage,
        MAIL_TRANSPORT: 'console',
        [portVar]: String(port),
      },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += chunk));
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try {
      await vi.waitFor(
        async () => {
          if (child.exitCode !== null) return; // помилка запуску: далі — перевірка з виводом
          const res = await fetch(`http://127.0.0.1:${port}/health`);
          expect(await res.json()).toMatchObject({ status: 'ok', db: 'up', queue: 'up' });
        },
        { timeout: 15_000, interval: 100 },
      );
      expect(child.exitCode, output).toBeNull();
      child.kill('SIGTERM');
      expect(await exited, output).toBe(0);
    } finally {
      child.kill('SIGKILL');
    }
  });
});

describe('JobEventsListener', () => {
  it('completed and failed jobs of both queues reach ProgressPublisher', async () => {
    const connection = () => createRedis(TEST_REDIS_URL, () => {});
    const emit = vi.fn();
    const listener = startJobEventsListener({
      connectionFactory: connection,
      progressPublisher: /** @type {any} */ ({ emit }),
    });
    const shared = connection();
    const queues = ['generation', 'maintenance'].map((n) => new Queue(n, { connection: shared }));
    const workers = queues.map(
      ({ name }) =>
        new Worker(
          name,
          async (job) => {
            if (job.data.fail) throw new Error('llm-rejected');
            return { outcome: 'done' };
          },
          { connection: connection() },
        ),
    );
    // Слухач читає лише нові події: чекаємо, доки обидва з'єднання почнуть читання.
    await vi.waitFor(async () => expect(await blockedReaders(shared)).toBeGreaterThanOrEqual(2), {
      timeout: 10_000,
      interval: 50,
    });
    try {
      for (const queue of queues) {
        const ok = await queue.add('job', {});
        const bad = await queue.add('job', { fail: true });
        await vi.waitFor(
          () => {
            expect(emit).toHaveBeenCalledWith(`${queue.name}.completed`, {
              jobId: ok.id,
              result: { outcome: 'done' },
            });
            expect(emit).toHaveBeenCalledWith(`${queue.name}.failed`, {
              jobId: bad.id,
              failedReason: 'llm-rejected',
            });
          },
          { timeout: 10_000, interval: 50 },
        );
      }
    } finally {
      await Promise.all([...workers, ...queues].map((x) => x.close()));
      await listener.close();
      shared.disconnect();
    }
  });
});

/** З'єднання QueueEvents, що чекають на XREAD. @param {import('ioredis').Redis} client */
const blockedReaders = async (client) =>
  String(await client.client('LIST'))
    .split('\n')
    .filter((l) => l.includes('cmd=xread')).length;
