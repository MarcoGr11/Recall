// Зріз 6 на справжніх PostgreSQL (ролі recall_app і recall_worker) і Redis: завантаження PDF
// (pdfjs у worker_threads, LocalFileStorage) → задача генерації (RedisIdempotencyStore,
// BudgetGuard, BullMQ) → Worker BullMQ з GenerationJobHandler і StubLlmClient → чернетки →
// затвердження; ідемпотентність, конкурентний BudgetGuard, dead letter (SRS-FUN-22…27,
// SRS-FUN-29, SRS-FUN-52, SRS-FUN-64, SRS-FUN-73, SRS-NFR-ASYNC-03, SRS-NFR-COST-02,
// SRS-NFR-REL-02). Справжній Claude API не викликається.
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnrecoverableError, Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { LlmError } from '../../src/core/errors/index.js';
import { createApp } from '../../src/inbound/http/app.js';
import {
  createTokenIssuer,
  createTokenVerifier,
} from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createGenerationJobHandler } from '../../src/inbound/queue/generationJobHandler.js';
import { createMaintenanceJobHandler } from '../../src/inbound/queue/maintenanceJobHandler.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { RedisIdempotencyStore } from '../../src/outbound/idempotency/redisIdempotencyStore.js';
import { StubLlmClient } from '../../src/outbound/llm/stubLlmClient.js';
import { PdfjsTextExtractor } from '../../src/outbound/pdf/pdfjsTextExtractor.js';
import {
  BullMqJobQueue,
  createRedis,
  generationBackoff,
  QUEUES,
} from '../../src/outbound/queue/bullmqJobQueue.js';
import { LocalFileStorage } from '../../src/outbound/storage/localFileStorage.js';
import { SESSION_ID, TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';
import { createUser } from '../helpers/factory.js';
import { makePdf } from '../helpers/pdf.js';

const issuer = createTokenIssuer(TEST_ENV);
const logger = createLogger({ name: 'test', level: 'silent' });
const KEY = () => crypto.randomUUID();

/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {import('kysely').Kysely<any>} */ let workerDb;
/** @type {import('ioredis').Redis} */ let redis;
/** @type {BullMqJobQueue} */ let queue;
/** @type {string} */ let filesDir;
/** @type {PdfjsTextExtractor} */ let pdf;
/** @type {Worker | undefined} */ let worker;

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  workerDb = connect('worker');
  redis = createRedis(TEST_REDIS_URL, () => {});
  queue = new BullMqJobQueue(redis, { backoffDelayMs: 20 });
  filesDir = await mkdtemp(join(tmpdir(), 'recall-files-'));
  pdf = new PdfjsTextExtractor();
});
afterAll(async () => {
  await queue.close();
  await redis.quit();
  await Promise.all([appDb.destroy(), workerDb.destroy(), db.destroy()]);
  await rm(filesDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await truncateAll(db);
  await redis.flushdb();
});
afterEach(async () => {
  await worker?.close();
  worker = undefined;
});

/** @param {import('kysely').Kysely<any>} executor @param {object} [extra] */
function core(executor, extra = {}, config = TEST_CORE_CONFIG) {
  const tm = new PgTransactionManager(executor);
  return createCore(
    {
      ...fakeAdapters(),
      transactionManager: tm,
      ...createRepositories(tm),
      jobQueue: queue,
      fileStorage: new LocalFileStorage(filesDir),
      pdfTextExtractor: pdf,
      idempotencyStore: new RedisIdempotencyStore(redis),
      logger,
      ...extra,
    },
    config,
  );
}

/** Backend API з роллю recall_app. @param {object} [config] */
const api = (config) =>
  createApp({
    core: core(appDb, { accessTokenIssuer: issuer }, /** @type {any} */ (config)),
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });

/** Generation Worker з роллю recall_worker і заданим LLM-клієнтом. */
function startWorker(llmClient = /** @type {any} */ (new StubLlmClient())) {
  const workerCore = core(
    workerDb,
    { llmClient },
    /** @type {any} */ ({
      ...TEST_CORE_CONFIG,
      generation: { maxTokens: 8000, baseDelayMs: 20 }, // 5 с, 10 с у production
    }),
  );
  worker = new Worker(QUEUES.generation, createGenerationJobHandler({ core: workerCore, logger }), {
    connection: createRedis(TEST_REDIS_URL, () => {}),
    concurrency: 2,
    settings: { backoffStrategy: generationBackoff },
  });
  return workerCore;
}

/** @param {import('express').Express} app @param {string} userId */
const as = (app, userId) => {
  const auth = { Authorization: `Bearer ${issuer.issue(userId, SESSION_ID)}` };
  return {
    get: (/** @type {string} */ p) => request(app).get(`/api/v1${p}`).set(auth),
    del: (/** @type {string} */ p) => request(app).delete(`/api/v1${p}`).set(auth),
    post: (/** @type {string} */ p, /** @type {object} */ b, key = KEY()) =>
      request(app).post(`/api/v1${p}`).set(auth).set('Idempotency-Key', key).send(b),
    upload: (/** @type {string} */ p, /** @type {Buffer} */ file) =>
      request(app)
        .post(`/api/v1${p}`)
        .set(auth)
        .attach('file', file, { filename: 'лекція.pdf', contentType: 'application/pdf' }),
  };
};

const LECTURE = makePdf([
  'Normal forms remove redundancy.\nThe third normal form removes transitive dependencies.',
  'An index speeds up lookups at the cost of slower writes.',
]);

/** Курс з темою і завантаженою лекцією. @param {import('express').Express} app */
async function setup(app) {
  const owner = await createUser(db, { email: 'teacher@chnu.edu.ua' });
  const c = as(app, owner);
  const course = (await c.post('/courses', { title: 'Бази даних', topics: [{ title: 'НФ' }] })).body
    .id;
  const topic = (
    await db.selectFrom('topics').select('id').where('course_id', '=', course).executeTakeFirst()
  )?.id;
  const up = await c.upload(`/courses/${course}/topics/${topic}/lecture-materials`, LECTURE);
  expect(up.status, up.text).toBe(201);
  return { owner, c, course, topic, material: up.body.id };
}

/** Очікування завершального стану в БД, потім стан через GET (SRS-FUN-52). */
async function settled(
  /** @type {ReturnType<typeof as>} */ c,
  /** @type {string} */ course,
  /** @type {string} */ jobId,
) {
  await vi.waitFor(
    async () => {
      const { status } = await db
        .selectFrom('generation_jobs')
        .select('status')
        .where('id', '=', jobId)
        .executeTakeFirstOrThrow();
      if (status !== 'done' && status !== 'dead') throw new Error(status);
    },
    { timeout: 10_000, interval: 50 },
  );
  return (await c.get(`/courses/${course}/generation-jobs/${jobId}`)).body;
}

describe('lecture → generation → moderation (UC-02)', () => {
  it('upload stores the file and metadata; PDF without text layer → 422; delete removes the file', async () => {
    const app = await api();
    const { c, course, topic, material } = await setup(app);
    const list = await c.get(`/courses/${course}/lecture-materials`);
    expect(list.body).toMatchObject({
      total: 1,
      items: [{ id: material, topicId: topic, fileName: 'лекція.pdf', pageCount: 2 }],
    });
    expect(list.body.items[0].textTokens).toBeGreaterThan(30);
    expect(await readdir(filesDir)).toHaveLength(1);

    const scan = await c.upload(
      `/courses/${course}/topics/${topic}/lecture-materials`,
      makePdf([null]),
    );
    expect(scan.status).toBe(422);
    expect(scan.body.type).toBe('/problems/pdf-no-text-layer');

    expect((await c.del(`/courses/${course}/lecture-materials/${material}`)).status).toBe(204);
    expect(await readdir(filesDir)).toHaveLength(0);
  });

  it('archived topic: upload and generation → 422 invalid-reference', async () => {
    const app = await api();
    const { c, course, topic, material } = await setup(app);
    await db
      .updateTable('topics')
      .set({ archived_at: new Date() })
      .where('id', '=', topic)
      .execute();
    const up = await c.upload(`/courses/${course}/topics/${topic}/lecture-materials`, LECTURE);
    expect(up.body.type).toBe('/problems/invalid-reference');
    const gen = await c.post(`/courses/${course}/generation-jobs`, {
      type: 'lecture_test',
      lectureMaterialId: material,
    });
    expect(gen.status).toBe(422);
    expect(gen.body.errors[0].pointer).toBe('/lectureMaterialId');
  });

  it('full cycle: 202 → worker → done with drafts → bulk approval; material is then protected', async () => {
    const app = await api();
    const { owner, c, course, material } = await setup(app);
    const workerCore = startWorker();

    const res = await c.post(`/courses/${course}/generation-jobs`, {
      type: 'lecture_test',
      lectureMaterialId: material,
      questionCount: 6,
    });
    expect(res.status).toBe(202);
    const jobId = res.body.items[0].id;
    expect(res.headers.location).toBe(`/api/v1/courses/${course}/generation-jobs/${jobId}`);

    const job = await settled(c, course, jobId);
    expect(job).toMatchObject({
      status: 'done',
      attemptsMade: 1,
      draftsCount: 6,
      generationNo: 1,
      error: null,
    });

    const usage = await db
      .selectFrom('generation_jobs')
      .select(['model', 'cost_usd'])
      .where('id', '=', jobId)
      .executeTakeFirstOrThrow();
    expect(usage.model).toBe('stub');

    // Адресат події generation.done (SRS-FUN-30).
    const key = (
      await db
        .selectFrom('generation_jobs')
        .select('idempotency_key')
        .where('id', '=', jobId)
        .executeTakeFirstOrThrow()
    ).idempotency_key;
    expect(
      await workerCore.generation.generationJobService.findFinished(key.toString('hex')),
    ).toMatchObject({ requestedBy: owner, job: { id: jobId } });

    const drafts = await c.get(`/courses/${course}/questions?status=draft&limit=100`);
    expect(drafts.body.total).toBe(6);
    expect(drafts.body.items[0]).toMatchObject({
      source: 'lecture',
      generationJobId: jobId,
      status: 'draft',
    });

    const [first, second, ...rest] = drafts.body.items;
    const rejected = await c.post(`/courses/${course}/questions/${first.id}/rejection`, {
      version: first.version,
      reason: 'Неточне формулювання',
    });
    expect(rejected.body).toMatchObject({
      status: 'rejected',
      rejectReason: 'Неточне формулювання',
    });
    const again = await c.post(`/courses/${course}/questions/${first.id}/approval`, {
      version: rejected.body.version,
    });
    expect(again.status).toBe(409);
    expect(again.body.type).toBe('/problems/question-not-draft');

    const one = await c.post(`/courses/${course}/questions/${second.id}/approval`, {
      version: second.version,
    });
    expect(one.body.status).toBe('approved');

    const stale = await c.post(`/courses/${course}/question-approvals`, {
      items: rest.map((q, i) => ({
        questionId: q.id,
        version: i === 0 ? q.version + 1 : q.version,
      })),
    });
    expect(stale.status).toBe(409);
    expect(stale.body.errors[0].pointer).toBe('/items/0');
    const bulk = await c.post(`/courses/${course}/question-approvals`, {
      items: rest.map((q) => ({ questionId: q.id, version: q.version })),
    });
    expect(bulk.body).toEqual({ approved: 4 });

    const actions = await db
      .selectFrom('audit_log')
      .select('action')
      .where('entity', '=', 'question')
      .execute();
    expect(actions.map((a) => a.action).sort()).toEqual([
      'approve',
      'approve',
      'approve',
      'approve',
      'approve',
      'reject',
    ]);

    const del = await c.del(`/courses/${course}/lecture-materials/${material}`);
    expect(del.body.type).toBe('/problems/has-dependencies');

    const listed = await c.get(`/courses/${course}/generation-jobs?status=done`);
    expect(listed.body).toMatchObject({ total: 1, items: [{ id: jobId }] });
  });

  it('regeneration: generation_no + 1 and earlier stems are sent to the model (GAP-13)', async () => {
    const app = await api();
    const { c, course, material } = await setup(app);
    const llm = new StubLlmClient();
    const spy = vi.spyOn(llm, 'generate');
    startWorker(llm);
    const body = { type: 'lecture_test', lectureMaterialId: material, questionCount: 5 };
    await settled(
      c,
      course,
      (await c.post(`/courses/${course}/generation-jobs`, body)).body.items[0].id,
    );

    // Без regenerate — той самий серверний ключ і та сама задача (SRS-NFR-REL-02).
    const same = await c.post(`/courses/${course}/generation-jobs`, body);
    expect(same.body.items[0]).toMatchObject({ generationNo: 1, status: 'done' });

    const next = await c.post(`/courses/${course}/generation-jobs`, { ...body, regenerate: true });
    expect(next.body.items[0].generationNo).toBe(2);
    await settled(c, course, next.body.items[0].id);
    expect(spy.mock.calls[1][0].prompt).toContain('<existing_questions>');
  });
});

describe('Idempotency-Key (§2.5.2, EF-02C)', () => {
  it('repeat → the same job; other body → 422; one generation_jobs row', async () => {
    const app = await api();
    const { c, course, material } = await setup(app);
    const key = KEY();
    const body = { type: 'lecture_test', lectureMaterialId: material };
    const first = await c.post(`/courses/${course}/generation-jobs`, body, key);
    const repeat = await c.post(`/courses/${course}/generation-jobs`, body, key);
    expect(repeat.status).toBe(202);
    expect(repeat.body.items[0].id).toBe(first.body.items[0].id);

    const other = await c.post(
      `/courses/${course}/generation-jobs`,
      { ...body, questionCount: 15 },
      key,
    );
    expect(other.status).toBe(422);
    expect(other.body.type).toBe('/problems/idempotency-key-mismatch');

    expect(await db.selectFrom('generation_jobs').select('id').execute()).toHaveLength(1);
    expect(await queue.generation.getJobCounts('waiting')).toEqual({ waiting: 1 });
  });

  it('concurrent requests with one key create one job', async () => {
    const app = await api();
    const { c, course, material } = await setup(app);
    const key = KEY();
    const body = { type: 'lecture_test', lectureMaterialId: material };
    const res = await Promise.all(
      Array.from({ length: 5 }, () => c.post(`/courses/${course}/generation-jobs`, body, key)),
    );
    expect(res.filter((r) => r.status === 202).length).toBeGreaterThanOrEqual(1);
    expect(
      res.every((r) => r.status === 202 || r.body.type === '/problems/idempotency-key-in-progress'),
    ).toBe(true);
    expect(await db.selectFrom('generation_jobs').select('id').execute()).toHaveLength(1);
  });
});

describe('BudgetGuard under concurrency (SRS-NFR-COST-02)', () => {
  it('pg_advisory_xact_lock: of 6 parallel jobs only the reserve-covered 2 are queued', async () => {
    // Квота курсу 0,05 USD: резерв 0,024 × 2 = 0,048 вміщається, × 3 = 0,072 — ні.
    const app = await api({ ...TEST_CORE_CONFIG, budget: { dailyUsd: 2, courseDailyUsd: 0.05 } });
    const { c, course, topic, material } = await setup(app);
    const materials = [material];
    for (let i = 0; i < 5; i++)
      materials.push(
        (
          await c.upload(
            `/courses/${course}/topics/${topic}/lecture-materials`,
            makePdf([`Lecture ${i}`]),
          )
        ).body.id,
      );

    const res = await Promise.all(
      materials.map((m) =>
        c.post(`/courses/${course}/generation-jobs`, {
          type: 'lecture_test',
          lectureMaterialId: m,
        }),
      ),
    );
    expect(res.map((r) => r.status).sort()).toEqual([202, 202, 429, 429, 429, 429]);
    const limited = /** @type {any} */ (res.find((r) => r.status === 429));
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.body.type).toBe('/problems/budget-exceeded');

    const budget = await c.get(`/courses/${course}/generation-budget`);
    expect(budget.body).toMatchObject({ courseLimitUsd: 0.05, courseUsedUsd: 0.048 });
  });
});

describe('retries and dead letter (SRS-NFR-ASYNC-03)', () => {
  /** @param {ReturnType<typeof as>} c @param {string} course @param {string} material */
  const generate = async (c, course, material) =>
    (
      await c.post(`/courses/${course}/generation-jobs`, {
        type: 'lecture_test',
        lectureMaterialId: material,
      })
    ).body.items[0].id;

  it('Claude API unavailable three times → dead after 3 attempts, BullMQ job failed', async () => {
    const app = await api();
    const { c, course, material } = await setup(app);
    const generateFn = vi.fn(async () =>
      Promise.reject(new LlmError('unavailable', { status: 529 })),
    );
    startWorker({ generate: generateFn });
    const job = await settled(c, course, await generate(c, course, material));
    expect(job).toMatchObject({
      status: 'dead',
      attemptsMade: 3,
      error: 'llm-unavailable',
      draftsCount: 0,
    });
    expect(generateFn).toHaveBeenCalledTimes(3);
    await vi.waitFor(async () =>
      expect(await queue.generation.getJobCounts('failed')).toEqual({ failed: 1 }),
    );
  });

  it('HTTP 401 → dead at once without retries', async () => {
    const app = await api();
    const { c, course, material } = await setup(app);
    const generateFn = vi.fn(async () => Promise.reject(new LlmError('rejected', { status: 401 })));
    startWorker({ generate: generateFn });
    const job = await settled(c, course, await generate(c, course, material));
    expect(job).toMatchObject({ status: 'dead', attemptsMade: 1, error: 'llm-rejected' });
    expect(generateFn).toHaveBeenCalledTimes(1);
  });

  it('invalid JSON once → retry succeeds on the second attempt; usage of both calls is counted', async () => {
    const app = await api();
    const { c, course, material } = await setup(app);
    const stub = new StubLlmClient();
    let calls = 0;
    startWorker({
      generate: async (/** @type {any} */ r) => {
        const res = await stub.generate(r);
        return ++calls === 1
          ? { ...res, content: '{"questions": [', usage: { inputTokens: 1000, outputTokens: 10 } }
          : res;
      },
    });
    const job = await settled(c, course, await generate(c, course, material));
    expect(job).toMatchObject({ status: 'done', attemptsMade: 2, draftsCount: 10 });
    const row = await db
      .selectFrom('generation_jobs')
      .select(['tokens_in', 'tokens_out'])
      .where('id', '=', job.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ tokens_in: 1000, tokens_out: 10 });
  });
});

describe('budget reserve and reconciliation (BR-19, SRS-NFR-COST-02)', () => {
  const HOUR_AGO = () => new Date(Date.now() - 3_600_000);
  /** Задача в черзі без worker і її стан у PostgreSQL. @param {object} patch */
  async function stuck(patch) {
    const app = await api();
    const s = await setup(app);
    const res = await s.c.post(`/courses/${s.course}/generation-jobs`, {
      type: 'lecture_test',
      lectureMaterialId: s.material,
    });
    const id = res.body.items[0].id;
    await db.updateTable('generation_jobs').set(patch).where('id', '=', id).execute();
    const used = async () =>
      (await s.c.get(`/courses/${s.course}/generation-budget`)).body.courseUsedUsd;
    return { ...s, id, used };
  }
  const tick = () =>
    createMaintenanceJobHandler({ core: core(workerDb), logger })(
      /** @type {any} */ ({ id: '1', name: 'maintenance-minutely' }),
    );
  const state = (/** @type {string} */ id) =>
    db
      .selectFrom('generation_jobs')
      .select(['status', 'error'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  it('a job waiting for a retry (failed) keeps its reserve', async () => {
    const s = await stuck({ status: 'failed', started_at: new Date() });
    expect(await s.used()).toBe(0.024);
  });

  it('processing job exhausted in BullMQ → dead worker-lost, reserve released, author notified', async () => {
    const s = await stuck({ status: 'processing', attempts_made: 1, started_at: HOUR_AGO() });
    // Worker аварійно завершувався: BullMQ вичерпав спроби, а стан у PostgreSQL не змінився.
    const crash = new Worker(
      QUEUES.generation,
      async () => Promise.reject(new UnrecoverableError('job stalled more than allowable limit')),
      { connection: createRedis(TEST_REDIS_URL, () => {}) },
    );
    await vi.waitFor(async () =>
      expect(await queue.generation.getJobCountByTypes('failed')).toBe(1),
    );
    await crash.close();
    expect(await s.used()).toBe(0.024);

    const result = await tick();
    expect(await state(s.id)).toEqual({ status: 'dead', error: 'worker-lost' });
    expect(await s.used()).toBe(0);
    const [jobId] = /** @type {any} */ (result).deadGenerationJobs;
    expect(await core(appDb).generation.generationJobService.findFinished(jobId)).toMatchObject({
      requestedBy: s.owner,
      job: { id: s.id, status: 'dead' },
    });
  });

  it('processing job lost by Redis is queued again and completes', async () => {
    const s = await stuck({ status: 'processing', attempts_made: 1, started_at: HOUR_AGO() });
    await redis.flushdb();
    expect(await tick()).toMatchObject({ requeuedJobs: 1, deadGenerationJobs: [] });
    startWorker();
    expect(await settled(s.c, s.course, s.id)).toMatchObject({ status: 'done', draftsCount: 10 });
  });

  it('a job in progress or present in the queue is left alone', async () => {
    const fresh = await stuck({ status: 'processing', attempts_made: 1, started_at: new Date() });
    expect(await tick()).toMatchObject({ requeuedJobs: 0, deadGenerationJobs: [] });
    await db
      .updateTable('generation_jobs')
      .set({ started_at: HOUR_AGO() })
      .where('id', '=', fresh.id)
      .execute();
    await tick();
    expect(await state(fresh.id)).toEqual({ status: 'processing', error: null });
    expect(await queue.generation.getJobCountByTypes('waiting')).toBe(1);
  });
});

describe('PDF page limit (BR-23, SRS-FUN-51)', () => {
  it('a document over the limit is rejected without extracting its text', async () => {
    const path = join(filesDir, 'long.pdf');
    await writeFile(path, makePdf(Array.from({ length: 61 }, (_, i) => `Page ${i + 1}`)));
    expect(await pdf.extract(path, 60)).toEqual({ text: '', pageCount: 61 });
    expect((await pdf.extract(path, 61)).text).toContain('Page 61');
  });

  it('upload of 61 pages → 422 pdf-too-long', async () => {
    const { c, course, topic } = await setup(await api());
    const res = await c.upload(
      `/courses/${course}/topics/${topic}/lecture-materials`,
      makePdf(Array.from({ length: 61 }, () => 'Page')),
    );
    expect(res.status).toBe(422);
    expect(res.body.type).toBe('/problems/pdf-too-long');
  });
});

describe('deleted course and archived topic (BR-11, SRS-FUN-66)', () => {
  /** @param {ReturnType<typeof as>} c @param {string} course @param {string} material */
  const queueJob = async (c, course, material) => {
    const res = await c.post(`/courses/${course}/generation-jobs`, {
      type: 'lecture_test',
      lectureMaterialId: material,
    });
    expect(res.status, res.text).toBe(202);
    return /** @type {string} */ (res.body.items[0].id);
  };
  /** @param {string} id */
  const row = (id) =>
    db
      .selectFrom('generation_jobs')
      .select(['status', 'error', 'drafts_count'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  /** @param {string} id */
  const finished = (id) =>
    vi.waitFor(
      async () => {
        const r = await row(id);
        if (r.status !== 'done' && r.status !== 'dead') throw new Error(r.status);
        return r;
      },
      { timeout: 10_000, interval: 50 },
    );

  it('course deletion turns queued jobs dead in the same transaction; the worker does not call the model', async () => {
    const app = await api();
    const { c, course, material } = await setup(app);
    const id = await queueJob(c, course, material);
    expect((await c.del(`/courses/${course}`)).status).toBe(204);
    expect(await row(id)).toEqual({ status: 'dead', error: 'course-deleted', drafts_count: 0 });
    const generateFn = vi.fn();
    startWorker({ generate: generateFn });
    await vi.waitFor(async () =>
      expect(await queue.generation.getJobCounts('completed')).toEqual({ completed: 1 }),
    );
    expect(generateFn).not.toHaveBeenCalled();
    const drafts = await db
      .selectFrom('questions')
      .select((e) => e.fn.countAll().as('n'))
      .where('course_id', '=', course)
      .executeTakeFirstOrThrow();
    expect(Number(drafts.n)).toBe(0);
  });

  it('a job of a course deleted before processing (retry pending) → dead course-deleted', async () => {
    const app = await api();
    const { c, course, material } = await setup(app);
    const id = await queueJob(c, course, material);
    // Курс видалено, поки задача чекала повтору (стан failed): deleteCourse її не зачіпає.
    await db
      .updateTable('generation_jobs')
      .set({ status: 'failed' })
      .where('id', '=', id)
      .execute();
    await db
      .updateTable('courses')
      .set({ deleted_at: new Date() })
      .where('id', '=', course)
      .execute();
    const generateFn = vi.fn();
    startWorker({ generate: generateFn });
    expect(await finished(id)).toEqual({
      status: 'dead',
      error: 'course-deleted',
      drafts_count: 0,
    });
    expect(generateFn).not.toHaveBeenCalled();
  });

  it('a job whose material topic was archived after queuing → dead topic-archived', async () => {
    const app = await api();
    const { c, course, topic, material } = await setup(app);
    const id = await queueJob(c, course, material);
    await db
      .updateTable('topics')
      .set({ archived_at: new Date() })
      .where('id', '=', topic)
      .execute();
    const generateFn = vi.fn();
    startWorker({ generate: generateFn });
    expect(await finished(id)).toEqual({
      status: 'dead',
      error: 'topic-archived',
      drafts_count: 0,
    });
    expect(generateFn).not.toHaveBeenCalled();
  });
});
