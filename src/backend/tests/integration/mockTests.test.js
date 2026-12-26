// Зріз 8 на справжніх PostgreSQL (ролі recall_app і recall_worker) і Redis: зразок тесту зі
// структурою → задачі-партії mock_questions (BullMQ, StubLlmClient, фільтр Жаккара) →
// модерація → публікація → спроба mock_test з подіями антисписування → результати групи;
// резерв питань зразка до дати заходу (GAP-43), закриття після дати, видалення лише без спроб,
// щодобове видалення подій за строком (SRS-FUN-10, 31, 32, 34–39, 49, 64, 70).
// Справжній Claude API не викликається.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { addDays } from '../../src/core/domain/sm2.js';
import { kyivToday } from '../../src/core/modules/courses/index.js';
import { createApp } from '../../src/inbound/http/app.js';
import {
  createTokenIssuer,
  createTokenVerifier,
} from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createGenerationJobHandler } from '../../src/inbound/queue/generationJobHandler.js';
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
import { createAttempt, createControlEvent, createUser } from '../helpers/factory.js';
import { makePdf } from '../helpers/pdf.js';

const issuer = createTokenIssuer(TEST_ENV);
const logger = createLogger({ name: 'test', level: 'silent' });
const day = (/** @type {number} */ d) => addDays(kyivToday(new Date()), d);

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

const api = () =>
  createApp({
    core: core(appDb, { accessTokenIssuer: issuer }),
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });

function startWorker() {
  const workerCore = core(
    workerDb,
    { llmClient: new StubLlmClient() },
    /** @type {any} */ ({ ...TEST_CORE_CONFIG, generation: { maxTokens: 8000, baseDelayMs: 20 } }),
  );
  worker = new Worker(QUEUES.generation, createGenerationJobHandler({ core: workerCore, logger }), {
    connection: createRedis(TEST_REDIS_URL, () => {}),
    concurrency: 2,
    settings: { backoffStrategy: generationBackoff },
  });
}

/** @param {import('express').Express} app @param {string} userId */
const as = (app, userId) => {
  const auth = { Authorization: `Bearer ${issuer.issue(userId, SESSION_ID)}` };
  return {
    get: (/** @type {string} */ p) => request(app).get(`/api/v1${p}`).set(auth),
    del: (/** @type {string} */ p) => request(app).delete(`/api/v1${p}`).set(auth),
    put: (/** @type {string} */ p, /** @type {object} */ b) =>
      request(app).put(`/api/v1${p}`).set(auth).send(b),
    post: (/** @type {string} */ p, /** @type {object} */ b = {}) =>
      request(app)
        .post(`/api/v1${p}`)
        .set(auth)
        .set('Idempotency-Key', crypto.randomUUID())
        .send(b),
    upload: (/** @type {string} */ p, /** @type {object} */ structure, minutes = '30') =>
      request(app)
        .post(`/api/v1${p}`)
        .set(auth)
        .field('timeLimitMinutes', minutes)
        .field('structure', JSON.stringify(structure), { contentType: 'application/json' })
        .attach('file', SAMPLE, { filename: 'зразок.pdf', contentType: 'application/pdf' }),
  };
};

const SAMPLE = makePdf([
  '1. Which normal form removes transitive dependencies?\n2. What does an index speed up?',
]);

/** Курс із двома темами, заходом через 7 днів, студентом і зразком 5 single + 2 multi. */
async function setup(app) {
  const n = crypto.randomUUID().slice(0, 8);
  const owner = await createUser(db, { email: `owner-${n}@chnu.edu.ua` });
  const student = await createUser(db, { email: `st-${n}@chnu.edu.ua`, displayName: 'Олена' });
  const t = as(app, owner);
  const course = (
    await t.post('/courses', {
      title: 'Бази даних',
      topics: [{ title: 'НФ' }, { title: 'Індекси' }],
    })
  ).body.id;
  const [t1, t2] = (
    await db
      .selectFrom('topics')
      .select('id')
      .where('course_id', '=', course)
      .orderBy('position')
      .execute()
  ).map((r) => r.id);
  await db
    .insertInto('course_members')
    .values({ course_id: course, user_id: student, role: 'student' })
    .execute();
  const event = await createControlEvent(db, course, day(7));
  const structure = [
    { topicId: t1, questionType: 'single', questionCount: 5 },
    { topicId: t2, questionType: 'multi', questionCount: 2 },
  ];
  const up = await t.upload(`/courses/${course}/control-events/${event}/source-tests`, structure);
  expect(up.status, up.text).toBe(201);
  return { owner, student, t, s: as(app, student), course, t1, t2, event, source: up.body };
}

/** @param {string[]} ids */
async function settled(ids) {
  await vi.waitFor(
    async () => {
      const rows = await db
        .selectFrom('generation_jobs')
        .select('status')
        .where('id', 'in', ids)
        .execute();
      if (!rows.every((r) => r.status === 'done' || r.status === 'dead'))
        throw new Error('pending');
    },
    { timeout: 15_000, interval: 50 },
  );
}

describe('sample → generation → moderation → publication → attempt → results', () => {
  it('full cycle with reservation, events, closing after the event date', async () => {
    const app = await api();
    const c = await setup(app);
    expect(c.source).toMatchObject({ timeLimitMinutes: 30, pageCount: 1 });
    expect((await c.t.get(`/courses/${c.course}/source-tests`)).body.total).toBe(1);
    const M = `/courses/${c.course}/control-events/${c.event}/mock-test`;

    // Генерація: ⌈7 / 5⌉ = 2 партії; у відповіді 202 — усі задачі.
    startWorker();
    const gen = await c.t.post(`/courses/${c.course}/generation-jobs`, {
      type: 'mock_questions',
      sourceTestId: c.source.id,
    });
    expect(gen.status, gen.text).toBe(202);
    expect(gen.body.items.map((/** @type {any} */ j) => j.batchNo)).toEqual([1, 2]);
    expect(gen.headers.location).toContain(gen.body.items[0].id);
    await settled(gen.body.items.map((/** @type {any} */ j) => j.id));
    const drafts = await db
      .selectFrom('questions')
      .select(['id', 'version', 'topic_id', 'type', 'source', 'source_test_id'])
      .where('course_id', '=', c.course)
      .execute();
    expect(drafts).toHaveLength(14); // по 2 варіанти на кожне з 7 питань зразка
    expect(
      drafts.every((q) => q.source === 'source_test' && q.source_test_id === c.source.id),
    ).toBe(true);
    expect(drafts.filter((q) => q.topic_id === c.t2 && q.type === 'multi')).toHaveLength(4);

    // До модерації пул порожній → 422; після схвалення — 201, повторно — 200.
    const early = await c.t.put(M, { sourceTestId: c.source.id });
    expect(early.status).toBe(422);
    expect(early.body.type).toBe('/problems/insufficient-question-pool');
    const approved = await c.t.post(`/courses/${c.course}/question-approvals`, {
      items: drafts.map((q) => ({ questionId: q.id, version: q.version })),
    });
    expect(approved.status, approved.text).toBe(200);
    const pub = await c.t.put(M, { sourceTestId: c.source.id });
    expect(pub.status, pub.text).toBe(201);
    expect(pub.body).toMatchObject({
      controlEventId: c.event,
      timeLimitMinutes: 30,
      questionCount: 7,
    });
    expect((await c.t.put(M, { sourceTestId: c.source.id })).status).toBe(200);
    expect((await c.s.get(`/courses/${c.course}/mock-tests`)).body.items).toHaveLength(1);

    // Резерв GAP-43: до дати заходу питання зразка не видаються в practice.
    const practice = await c.s.post('/attempts', {
      mode: 'practice',
      courseId: c.course,
      topicId: c.t1,
    });
    expect(practice.body.type).toBe('/problems/insufficient-question-pool');

    // Спроба: структура зразка, ліміт часу зразка.
    const start = { mode: 'mock_test', courseId: c.course, controlEventId: c.event };
    const first = (await c.s.post('/attempts', start)).body;
    expect(first.questions).toHaveLength(7);
    expect(Date.parse(first.deadlineAt) - Date.parse(first.startedAt)).toBe(30 * 60_000);
    const at = new Date().toISOString();
    const ev = await c.s.post(`/attempts/${first.id}/events`, {
      events: [
        {
          clientEventId: crypto.randomUUID(),
          type: 'app_background',
          occurredAt: at,
          durationMs: 4000,
        },
        { clientEventId: crypto.randomUUID(), type: 'app_foreground', occurredAt: at },
      ],
    });
    expect(ev.body).toEqual({ accepted: 2, duplicates: 0, notStored: 0 });
    const q = first.questions[0];
    const correct = await db
      .selectFrom('question_options')
      .select('id')
      .where('question_id', '=', q.questionId)
      .where('is_correct', '=', true)
      .execute();
    await c.s.post(`/attempts/${first.id}/answers`, {
      questionId: q.questionId,
      optionIds: correct.map((o) => o.id),
    });
    const done = await c.s.post(`/attempts/${first.id}/completion`);
    expect(done.body).not.toHaveProperty('review');

    // Друга спроба: пул 2 × структура → без повторів питань першої.
    const second = (await c.s.post('/attempts', start)).body;
    const ids = (/** @type {any} */ a) => a.questions.map((/** @type {any} */ x) => x.questionId);
    expect(ids(second).filter((/** @type {string} */ id) => ids(first).includes(id))).toEqual([]);
    await c.s.post(`/attempts/${second.id}/completion`);

    const results = (await c.t.get(`${M}/results`)).body;
    expect(results.total).toBe(1);
    expect(results.items[0]).toMatchObject({
      userId: c.student,
      displayName: 'Олена',
      attempts: 2,
      bestScore: 1 / 7,
      lastScore: 0,
      lastExitCount: 0,
    });
    expect(results.items[0].topics.map((/** @type {any} */ x) => x.topicId).sort()).toEqual(
      [c.t1, c.t2].sort(),
    );

    // Видалення лише без спроб; журнал фіксує завантаження і публікації.
    expect((await c.t.del(M)).body.type).toBe('/problems/has-dependencies');
    const audit = await db
      .selectFrom('audit_log')
      .select(['action', 'entity'])
      .where('entity', 'in', ['source_test', 'mock_test'])
      .execute();
    expect(audit.map((a) => `${a.action}:${a.entity}`).sort()).toEqual([
      'publish:mock_test',
      'publish:mock_test',
      'upload:source_test',
    ]);

    // Дата заходу включно — ще можна; після дати — 422 mock-test-closed, резерв знято.
    await db
      .updateTable('control_events')
      .set({ event_date: day(0) })
      .where('id', '=', c.event)
      .execute();
    const today = await c.s.post('/attempts', start);
    expect(today.status).toBe(201);
    await c.s.post(`/attempts/${today.body.id}/completion`);
    await db
      .updateTable('control_events')
      .set({ event_date: day(-1) })
      .where('id', '=', c.event)
      .execute();
    const closed = await c.s.post('/attempts', start);
    expect(closed.status).toBe(422);
    expect(closed.body.type).toBe('/problems/mock-test-closed');
    const released = await c.s.post('/attempts', {
      mode: 'practice',
      courseId: c.course,
      topicId: c.t1,
    });
    expect(released.status).toBe(201);
  });

  it('structure validation; deletion without attempts → 204', async () => {
    const app = await api();
    const c = await setup(app);
    const url = `/courses/${c.course}/control-events/${c.event}/source-tests`;
    const one = { topicId: c.t1, questionType: 'single', questionCount: 1 };
    expect((await c.t.upload(url, [one, one])).status).toBe(400);
    expect(
      (
        await c.t.upload(url, [
          { ...one, questionCount: 60 },
          { ...one, questionType: 'multi', questionCount: 41 },
        ])
      ).status,
    ).toBe(400);
    expect((await c.t.upload(url, [{ ...one, topicId: crypto.randomUUID() }])).status).toBe(404);
    await db
      .updateTable('topics')
      .set({ archived_at: new Date() })
      .where('id', '=', c.t2)
      .execute();
    const archived = await c.t.upload(url, [{ ...one, topicId: c.t2 }]);
    expect(archived.status).toBe(422);
    expect(archived.body.errors[0].pointer).toBe('/structure/0/topicId');
    expect((await c.s.get(`/courses/${c.course}/source-tests`)).status).toBe(403);

    await db
      .insertInto('mock_tests')
      .values({ control_event_id: c.event, source_test_id: c.source.id, published_by: c.owner })
      .execute();
    const M = `/courses/${c.course}/control-events/${c.event}/mock-test`;
    expect((await c.t.del(M)).status).toBe(204);
    expect((await c.t.del(M)).status).toBe(404);
  });
});

describe('retention of anti-cheating events (SRS-FUN-49)', () => {
  it('deletes events 90 days after the last event of the course, aggregates stay', async () => {
    const owner = await createUser(db, { email: 'owner@chnu.edu.ua' });
    const student = await createUser(db, { email: 'student@chnu.edu.ua' });
    /** @param {number} offset днів від сьогодні до останнього заходу */
    const attemptWithEvents = async (offset) => {
      const { id: course } = await db
        .insertInto('courses')
        .values({ title: `Курс ${offset}`, created_by: owner })
        .returning('id')
        .executeTakeFirstOrThrow();
      const event = await createControlEvent(db, course, day(offset));
      const attempt = await createAttempt(db, {
        userId: student,
        mode: 'mock_test',
        courseId: course,
        controlEventId: event,
        status: 'finished',
      });
      await db
        .insertInto('attempt_events')
        .values(
          [1, 2].map(() => ({
            attempt_id: attempt,
            client_event_id: crypto.randomUUID(),
            type: 'app_background',
            occurred_at: new Date(),
            duration_ms: 1000,
          })),
        )
        .execute();
      await db
        .updateTable('attempts')
        .set({ exit_count: 2, away_ms: 2000 })
        .where('id', '=', attempt)
        .execute();
      return attempt;
    };
    const expired = await attemptWithEvents(-91);
    const boundary = await attemptWithEvents(-90);
    const fresh = await attemptWithEvents(-10);

    const purged = await core(workerDb).monitoring.antiCheatEventService.purgeExpired();
    expect(purged).toBe(2);
    const left = await db.selectFrom('attempt_events').select('attempt_id').execute();
    expect(new Set(left.map((r) => r.attempt_id))).toEqual(new Set([boundary, fresh]));
    const kept = await db
      .selectFrom('attempts')
      .select(['exit_count', 'away_ms'])
      .where('id', '=', expired)
      .executeTakeFirstOrThrow();
    expect(kept).toEqual({ exit_count: 2, away_ms: 2000 });
  });
});
