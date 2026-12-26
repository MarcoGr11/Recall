// Зріз 4 на справжніх PostgreSQL (ролі recall_app і recall_worker) і Redis: HTTP-конвеєр →
// TestDeliveryService, AttemptService, AntiCheatEventService, MasteryService → PgAttemptRepository,
// PgReviewStateRepository, PgAntiCheatEventRepository. Практика за темою, фіксація відповіді,
// транзакція завершення з відкатом, повторне і паралельне завершення, ліміт часу і задача
// maintenance, одна незавершена спроба, події антисписування, шлях видалення, прогрес
// (SRS-FUN-13…17, SRS-FUN-19, SRS-FUN-37…39, SRS-FUN-46, SRS-FUN-54, SRS-FUN-59…62,
// SRS-FUN-66, SRS-FUN-67, SRS-NFR-REL-01; VER-10, VER-11).
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { createMaintenanceJobHandler } from '../../src/inbound/queue/maintenanceJobHandler.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { SESSION_ID, TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';
import {
  attemptStatus,
  createAttempt,
  createControlEvent,
  createQuestion,
  createSourceTest,
  createUser,
} from '../helpers/factory.js';

const issuer = createTokenIssuer(TEST_ENV);
const logger = createLogger({ name: 'test', level: 'silent' });
const TODAY = () => kyivToday(new Date());

/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {import('kysely').Kysely<any>} */ let workerDb;
/** @type {import('ioredis').Redis} */ let redis;
/** @type {import('express').Express} */ let app;
/** @type {PgTransactionManager} */ let tm;
/** @type {ReturnType<typeof createRepositories>} */ let repos;
/** @type {import('../../src/composition/createCore.js').Core} */ let workerCore;

/** @param {Record<string, unknown>} [overrides] */
const appWith = (overrides = {}) =>
  createApp({
    core: createCore(
      { ...fakeAdapters(), transactionManager: tm, ...repos, logger, ...overrides },
      TEST_CORE_CONFIG,
    ),
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  workerDb = connect('worker');
  redis = createRedis(TEST_REDIS_URL, () => {});
  tm = new PgTransactionManager(appDb);
  repos = createRepositories(tm);
  app = await appWith();
  const wtm = new PgTransactionManager(workerDb);
  workerCore = createCore(
    { ...fakeAdapters(), transactionManager: wtm, ...createRepositories(wtm), logger },
    TEST_CORE_CONFIG,
  );
});
afterAll(async () => {
  await redis.quit();
  await Promise.all([appDb.destroy(), workerDb.destroy()]);
  await db.destroy();
});
beforeEach(async () => {
  await truncateAll(db);
  await redis.flushdb();
});

/** @param {string} userId @param {import('express').Express} [target] */
const as = (userId, target = app) => {
  const auth = { Authorization: `Bearer ${issuer.issue(userId, SESSION_ID)}` };
  return {
    get: (/** @type {string} */ p) => request(target).get(`/api/v1${p}`).set(auth),
    del: (/** @type {string} */ p) => request(target).delete(`/api/v1${p}`).set(auth),
    post: (/** @type {string} */ p, /** @type {object} */ b = {}) =>
      request(target).post(`/api/v1${p}`).set(auth).send(b),
  };
};

/** Курс з темами A і B, власник, студент і другий студент. */
async function course() {
  const owner = await createUser(db, { email: 'teacher@chnu.edu.ua' });
  const student = await createUser(db, { email: 'student@chnu.edu.ua' });
  const peer = await createUser(db, { email: 'peer@chnu.edu.ua' });
  const res = await as(owner).post('/courses', {
    title: 'Бази даних',
    topics: [{ title: 'A' }, { title: 'B' }],
  });
  const id = /** @type {string} */ (res.body.id);
  await db
    .insertInto('course_members')
    .values([
      { course_id: id, user_id: student, role: 'student' },
      { course_id: id, user_id: peer, role: 'student' },
    ])
    .execute();
  const rows = await db
    .selectFrom('topics')
    .select(['id', 'title'])
    .where('course_id', '=', id)
    .execute();
  const topic = Object.fromEntries(rows.map((t) => [t.title, /** @type {string} */ (t.id)]));
  /** n схвалених питань теми. @param {'A' | 'B'} t @param {number} n */
  const questions = async (t, n) => {
    const ids = [];
    for (let i = 0; i < n; i += 1)
      ids.push(
        await createQuestion(db, id, owner, {
          topicId: topic[t],
          status: 'approved',
          stem: `${t}${i}`,
        }),
      );
    return ids;
  };
  return { owner, student, peer, id, topic, questions };
}

/** Ідентифікатор варіанта «Так» (правильний) або «Ні». @param {string} questionId @param {boolean} correct */
const option = async (questionId, correct) =>
  /** @type {string} */ (
    (
      await db
        .selectFrom('question_options')
        .select('id')
        .where('question_id', '=', questionId)
        .where('text', '=', correct ? 'Так' : 'Ні')
        .executeTakeFirstOrThrow()
    ).id
  );

/** @param {string} userId @param {string} attemptId @param {string} questionId @param {boolean} correct */
const answer = async (userId, attemptId, questionId, correct) =>
  as(userId).post(`/attempts/${attemptId}/answers`, {
    questionId,
    optionIds: [await option(questionId, correct)],
  });

/** Спроба з минулим лімітом часу. @param {string} id */
const overdue = (id) =>
  db
    .updateTable('attempts')
    .set({
      started_at: new Date(Date.now() - 3_600_000),
      deadline_at: new Date(Date.now() - 60_000),
    })
    .where('id', '=', id)
    .execute();

const reviewStates = (/** @type {string} */ userId) =>
  db
    .selectFrom('review_states')
    .selectAll()
    .where('user_id', '=', userId)
    .orderBy('topic_id')
    .execute();

describe('practice by topic: start → answers → finish (SRS-FUN-13…17, SRS-FUN-59, SRS-FUN-62)', () => {
  it('issues approved questions without correctness, reveals them only after finishing', async () => {
    const c = await course();
    const ids = await c.questions('A', 3);
    await createQuestion(db, c.id, c.owner, { topicId: c.topic.A }); // чернетка
    const eventId = await createControlEvent(db, c.id, addDays(TODAY(), 5));
    const sample = await createSourceTest(db, {
      courseId: c.id,
      controlEventId: eventId,
      uploadedBy: c.owner,
    });
    await createQuestion(db, c.id, c.owner, {
      topicId: c.topic.A,
      status: 'approved',
      sourceTestId: sample,
    });

    const start = await as(c.student).post('/attempts', {
      mode: 'practice',
      courseId: c.id,
      topicId: c.topic.A,
    });
    expect(start.status).toBe(201);
    expect(start.headers.location).toBe(`/api/v1/attempts/${start.body.id}`);
    const attempt = start.body;
    expect(attempt).toMatchObject({
      mode: 'practice',
      status: 'in_progress',
      courseId: c.id,
      answers: [],
    });
    expect(attempt.questions.map((/** @type {any} */ q) => q.questionId).sort()).toEqual(
      [...ids].sort(),
    );
    expect(attempt.questions.map((/** @type {any} */ q) => q.position)).toEqual([1, 2, 3]);
    expect(JSON.stringify(attempt)).not.toMatch(/correct/i);
    expect(Date.parse(attempt.deadlineAt) - Date.parse(attempt.startedAt)).toBe(6 * 60_000);

    const first = await answer(c.student, attempt.id, ids[0], false);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ questionId: ids[0], answeredCount: 1, totalQuestions: 3 });
    expect(JSON.stringify(first.body)).not.toMatch(/correct/i);
    // Повторне надсилання замінює вибір без нового запису (SRS-FUN-16).
    expect((await answer(c.student, attempt.id, ids[0], true)).body.answeredCount).toBe(1);
    expect((await answer(c.student, attempt.id, ids[1], true)).body.answeredCount).toBe(2);
    const stored = await db
      .selectFrom('answers')
      .select('is_correct')
      .where('attempt_id', '=', attempt.id)
      .execute();
    expect(stored).toHaveLength(2);

    const finish = await as(c.student).post(`/attempts/${attempt.id}/completion`);
    expect(finish.status).toBe(200);
    expect(finish.body).toMatchObject({
      correctCount: 2,
      totalQuestions: 3,
      topics: [
        {
          topicId: c.topic.A,
          correct: 2,
          total: 3,
          quality: 3,
          scheduleUpdated: false,
          ef: null,
          intervalDays: null,
          repetitions: null,
          nextReview: null,
        },
      ],
    });
    expect(finish.body.review).toHaveLength(3);
    const review = finish.body.review.find((/** @type {any} */ r) => r.questionId === ids[2]);
    expect(review).toEqual({
      questionId: ids[2],
      selectedOptionIds: [],
      correctOptionIds: [await option(ids[2], true)],
      explanation: null,
    });
    expect(await reviewStates(c.student)).toEqual([]); // practice не змінює SM-2

    const again = await as(c.student).post(`/attempts/${attempt.id}/completion`);
    expect(again.text).toBe(finish.text); // байт-у-байт (EF-01B)
    const view = await as(c.student).get(`/attempts/${attempt.id}`);
    expect(view.body).toMatchObject({ status: 'finished', result: finish.body });
    expect(view.body.answers).toHaveLength(2);
  });

  it('access and pool errors: 403, 404, 422 archived topic and empty pool', async () => {
    const c = await course();
    await c.questions('A', 1);
    const other = await as(c.owner).post('/courses', { title: 'Інший', topics: [{ title: 'X' }] });
    const foreignTopic = (
      await db
        .selectFrom('topics')
        .select('id')
        .where('course_id', '=', other.body.id)
        .executeTakeFirstOrThrow()
    ).id;
    const start = (/** @type {string} */ user, /** @type {string} */ topicId) =>
      as(user).post('/attempts', { mode: 'practice', courseId: c.id, topicId });

    expect((await start(c.owner, c.topic.A)).body.type).toBe('/problems/forbidden');
    expect((await start(c.student, foreignTopic)).status).toBe(404);
    expect((await start(c.student, c.topic.B)).body.type).toBe(
      '/problems/insufficient-question-pool',
    );
    await db
      .updateTable('topics')
      .set({ archived_at: new Date() })
      .where('id', '=', c.topic.A)
      .execute();
    const archived = await start(c.student, c.topic.A);
    expect(archived.status).toBe(422);
    expect(archived.body.type).toBe('/problems/invalid-reference');
    expect(await db.selectFrom('attempts').select('id').execute()).toEqual([]);
  });

  it('previously wrong questions first, then never issued, up to 10 (SRS-FUN-59)', async () => {
    const c = await course();
    const ids = await c.questions('A', 12);
    const start = () =>
      as(c.student).post('/attempts', { mode: 'practice', courseId: c.id, topicId: c.topic.A });
    const first = (await start()).body;
    const issued = first.questions.map((/** @type {any} */ q) => q.questionId);
    expect(issued).toHaveLength(10);
    await answer(c.student, first.id, issued[3], false);
    await as(c.student).post(`/attempts/${first.id}/completion`);

    const second = (await start()).body.questions.map((/** @type {any} */ q) => q.questionId);
    const neverIssued = ids.filter((id) => !issued.includes(id));
    expect(second).toHaveLength(10);
    expect(second).toEqual(expect.arrayContaining([issued[3], ...neverIssued]));
  });
});

describe('answer submission errors (DF-02)', () => {
  it('404 foreign attempt or question, 422 option or deadline, 400 two options for single, 409 finished', async () => {
    const c = await course();
    const [q1, q2] = await c.questions('A', 2);
    const id = (
      await as(c.student).post('/attempts', {
        mode: 'practice',
        courseId: c.id,
        topicId: c.topic.A,
      })
    ).body.id;
    const [other] = await c.questions('B', 1);

    expect((await answer(c.peer, id, q1, true)).status).toBe(404);
    expect((await answer(c.student, id, other, true)).status).toBe(404);
    const wrongOption = await as(c.student).post(`/attempts/${id}/answers`, {
      questionId: q1,
      optionIds: [await option(q2, true)],
    });
    expect(wrongOption.body.type).toBe('/problems/option-not-in-question');
    const two = await as(c.student).post(`/attempts/${id}/answers`, {
      questionId: q1,
      optionIds: [await option(q1, true), await option(q1, false)],
    });
    expect(two.status).toBe(400);

    await overdue(id);
    const late = await answer(c.student, id, q1, true);
    expect(late.status).toBe(422);
    expect(late.body.type).toBe('/problems/attempt-expired');
    const finished = await as(c.student).post(`/attempts/${id}/completion`);
    expect(finished.status).toBe(200);
    expect(await attemptStatus(db, id)).toBe('expired'); // завершення після deadlineAt
    expect((await answer(c.student, id, q1, true)).body.type).toBe('/problems/attempt-finished');
  });
});

describe('finishing transaction and SM-2 (§2.8.1, SRS-FUN-19, SRS-NFR-REL-01)', () => {
  it('daily_plan updates ReviewState once per topic per day', async () => {
    const c = await course();
    const a = await c.questions('A', 3);
    const [b] = await c.questions('B', 1);
    const plan = await createAttempt(db, {
      userId: c.student,
      mode: 'daily_plan',
      questionIds: [...a, b],
    });
    for (const q of a) await answer(c.student, plan, q, true);

    const res = await as(c.student).post(`/attempts/${plan}/completion`);
    expect(res.status).toBe(200);
    const today = TODAY();
    expect(res.body.topics).toEqual(
      expect.arrayContaining([
        {
          topicId: c.topic.A,
          correct: 3,
          total: 3,
          quality: 5,
          scheduleUpdated: true,
          ef: 2.6,
          intervalDays: 1,
          repetitions: 1,
          nextReview: addDays(today, 1),
        },
        {
          topicId: c.topic.B,
          correct: 0,
          total: 1,
          quality: 0,
          scheduleUpdated: true,
          ef: 2.5,
          intervalDays: 1,
          repetitions: 0,
          nextReview: addDays(today, 1),
        },
      ]),
    );
    expect(res.body.review).toHaveLength(4);
    const states = await reviewStates(c.student);
    expect(
      states.map((s) => [s.topic_id, s.ef, s.interval_days, s.repetitions, s.last_quality]),
    ).toEqual(
      [
        [c.topic.A, '2.60', 1, 1, 5],
        [c.topic.B, '2.50', 1, 0, 0],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );

    // Друга спроба того самого дня: результат зберігається, SM-2 не змінюється (С-1).
    const again = await createAttempt(db, {
      userId: c.student,
      mode: 'daily_plan',
      questionIds: a,
    });
    const second = await as(c.student).post(`/attempts/${again}/completion`);
    expect(second.body.topics[0]).toMatchObject({
      quality: 0,
      scheduleUpdated: false,
      ef: 2.6,
      intervalDays: 1,
    });
    expect(await reviewStates(c.student)).toEqual(states);
  });

  it('failure after a ReviewState write rolls back the attempt and every state → 503', async () => {
    const c = await course();
    const [qa] = await c.questions('A', 1);
    const [qb] = await c.questions('B', 1);
    const plan = await createAttempt(db, {
      userId: c.student,
      mode: 'daily_plan',
      questionIds: [qa, qb],
    });
    const real = repos.reviewStateRepository;
    let writes = 0;
    const failing = await appWith({
      reviewStateRepository: {
        lock: real.lock.bind(real),
        upsert: async (/** @type {[any, any, any]} */ ...args) => {
          await real.upsert(...args);
          writes += 1;
          if (writes === 2) throw new Error('disk full');
        },
      },
    });
    const res = await as(c.student, failing).post(`/attempts/${plan}/completion`);
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('2');
    expect(writes).toBe(2);
    expect(await attemptStatus(db, plan)).toBe('in_progress');
    expect(await reviewStates(c.student)).toEqual([]);
    expect(
      (
        await db
          .selectFrom('attempts')
          .select('result')
          .where('id', '=', plan)
          .executeTakeFirstOrThrow()
      ).result,
    ).toBeNull();

    expect((await as(c.student).post(`/attempts/${plan}/completion`)).status).toBe(200);
    expect(await reviewStates(c.student)).toHaveLength(2);
  });

  it('parallel finishes return the same result and update ReviewState once', async () => {
    const c = await course();
    const a = await c.questions('A', 2);
    const plan = await createAttempt(db, { userId: c.student, mode: 'daily_plan', questionIds: a });
    await answer(c.student, plan, a[0], true);
    const [x, y] = await Promise.all(
      [0, 1].map(() => as(c.student).post(`/attempts/${plan}/completion`)),
    );
    expect([x.status, y.status]).toEqual([200, 200]);
    expect(x.body).toEqual(y.body);
    const [state] = await reviewStates(c.student);
    expect(state).toMatchObject({ repetitions: 1, interval_days: 1, last_quality: 3 });
  });

  it('someone else finishing → 404 without revealing the attempt', async () => {
    const c = await course();
    const plan = await createAttempt(db, {
      userId: c.student,
      mode: 'daily_plan',
      questionIds: await c.questions('A', 1),
    });
    expect((await as(c.peer).post(`/attempts/${plan}/completion`)).status).toBe(404);
    expect((await as(c.peer).get(`/attempts/${plan}`)).status).toBe(404);
    expect(await attemptStatus(db, plan)).toBe('in_progress');
  });
});

describe('time limit and maintenance (SRS-FUN-15)', () => {
  it('worker expires overdue attempts with SM-2 for daily_plan; fresh ones stay', async () => {
    const c = await course();
    const a = await c.questions('A', 1);
    const late = await createAttempt(db, { userId: c.student, mode: 'daily_plan', questionIds: a });
    await answer(c.student, late, a[0], true);
    await overdue(late);
    const fresh = await createAttempt(db, { userId: c.peer, mode: 'daily_plan', questionIds: a });

    const handler = createMaintenanceJobHandler({ core: workerCore, logger });
    const tick = (/** @type {string} */ name) => handler(/** @type {any} */ ({ id: '1', name }));
    expect(await tick('maintenance-daily')).toEqual({
      expiredAttemptIds: [],
      purgedEvents: 0,
      purgedCourses: 0,
    });
    expect(await tick('maintenance-minutely')).toEqual({
      expiredAttemptIds: [late],
      requeuedJobs: 0,
      deadGenerationJobs: [],
    });
    expect(await tick('maintenance-minutely')).toEqual({
      expiredAttemptIds: [],
      requeuedJobs: 0,
      deadGenerationJobs: [],
    });

    expect(await attemptStatus(db, late)).toBe('expired');
    expect(await attemptStatus(db, fresh)).toBe('in_progress');
    const [state] = await reviewStates(c.student);
    expect(state).toMatchObject({ topic_id: c.topic.A, repetitions: 1, last_quality: 4 });
    const view = await as(c.student).get(`/attempts/${late}`);
    expect(view.body).toMatchObject({
      status: 'expired',
      result: { correctCount: 1, totalQuestions: 1 },
    });
  });

  it('one unfinished attempt per mode: 409 with attemptId; overdue one is expired first', async () => {
    const c = await course();
    await c.questions('A', 2);
    await createAttempt(db, {
      userId: c.student,
      mode: 'daily_plan',
      questionIds: await c.questions('B', 1),
    });
    const body = { mode: 'practice', courseId: c.id, topicId: c.topic.A };
    const [x, y] = await Promise.all([0, 1].map(() => as(c.student).post('/attempts', body)));
    const created = [x, y].find((r) => r.status === 201);
    const rejected = [x, y].find((r) => r.status === 409);
    expect(rejected?.body.type).toBe('/problems/attempt-in-progress');
    if (rejected?.body.attemptId) expect(rejected.body.attemptId).toBe(created?.body.id);
    const again = await as(c.student).post('/attempts', body);
    expect(again.body).toMatchObject({
      type: '/problems/attempt-in-progress',
      attemptId: created?.body.id,
    });

    await overdue(created?.body.id);
    const next = await as(c.student).post('/attempts', body);
    expect(next.status).toBe(201);
    expect(await attemptStatus(db, created?.body.id)).toBe('expired');
  });
});

describe('anti-cheat events (SRS-FUN-37…39, GAP-40)', () => {
  it('practice keeps the larger totals; events are rejected', async () => {
    const c = await course();
    await c.questions('A', 1);
    const id = (
      await as(c.student).post('/attempts', {
        mode: 'practice',
        courseId: c.id,
        topicId: c.topic.A,
      })
    ).body.id;
    const post = (/** @type {object} */ b) => as(c.student).post(`/attempts/${id}/events`, b);
    expect((await post({ totals: { exitCount: 3, awayMs: 5000 } })).body).toEqual({
      accepted: 0,
      duplicates: 0,
      notStored: 0,
    });
    await post({ totals: { exitCount: 2, awayMs: 9000 } });
    const bad = await post({
      events: [
        {
          clientEventId: crypto.randomUUID(),
          type: 'app_background',
          occurredAt: new Date().toISOString(),
        },
      ],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].pointer).toBe('/events');
    const row = await db
      .selectFrom('attempts')
      .select(['exit_count', 'away_ms'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ exit_count: 3, away_ms: 9000 });
    expect(await db.selectFrom('attempt_events').select('id').execute()).toEqual([]);
    expect(
      (await as(c.peer).post(`/attempts/${id}/events`, { totals: { exitCount: 1, awayMs: 1 } }))
        .status,
    ).toBe(404);
  });

  it('mock_test stores events once by clientEventId and recomputes the aggregate', async () => {
    const c = await course();
    const eventId = await createControlEvent(db, c.id, addDays(TODAY(), 7));
    const mock = await createAttempt(db, {
      userId: c.student,
      mode: 'mock_test',
      courseId: c.id,
      controlEventId: eventId,
      questionIds: await c.questions('A', 1),
    });
    const at = new Date().toISOString();
    const away = { clientEventId: crypto.randomUUID(), type: 'app_background', occurredAt: at };
    const back = {
      clientEventId: crypto.randomUUID(),
      type: 'app_foreground',
      occurredAt: at,
      durationMs: 4000,
    };
    const post = (/** @type {object} */ b) => as(c.student).post(`/attempts/${mock}/events`, b);
    expect((await post({ events: [away, back] })).body).toEqual({
      accepted: 2,
      duplicates: 0,
      notStored: 0,
    });
    const shot = { clientEventId: crypto.randomUUID(), type: 'screenshot', occurredAt: at };
    expect((await post({ events: [away, back, shot] })).body).toEqual({
      accepted: 1,
      duplicates: 2,
      notStored: 0,
    });
    expect((await post({ totals: { exitCount: 9, awayMs: 1 } })).body.errors[0].pointer).toBe(
      '/totals',
    );
    const row = await db
      .selectFrom('attempts')
      .select(['exit_count', 'away_ms'])
      .where('id', '=', mock)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ exit_count: 1, away_ms: 4000 });

    // Зміщення понад ±15:59 PostgreSQL не приймає: подію збережено в UTC (SEC-01).
    const far = {
      clientEventId: crypto.randomUUID(),
      type: 'screenshot',
      occurredAt: '2026-12-26T10:00:00+16:00',
    };
    expect((await post({ events: [far] })).body).toMatchObject({ accepted: 1, duplicates: 0 });
    const saved = await db
      .selectFrom('attempt_events')
      .select('occurred_at')
      .where('client_event_id', '=', far.clientEventId)
      .executeTakeFirstOrThrow();
    expect(saved.occurred_at.toISOString()).toBe('2026-12-25T18:00:00.000Z');

    await as(c.student).post(`/attempts/${mock}/completion`);
    expect((await post({ events: [shot] })).body.type).toBe('/problems/attempt-finished');
    const result = await as(c.student).get(`/attempts/${mock}`);
    expect(result.body.result).not.toHaveProperty('review'); // GAP-02
  });
});

describe('limit of 2000 stored events per mock_test attempt (SEC-06, SRS-NFR-SEC-08)', () => {
  const leave = (/** @type {object} */ over = {}) => ({
    clientEventId: crypto.randomUUID(),
    type: 'app_background',
    occurredAt: new Date().toISOString(),
    durationMs: 1000,
    ...over,
  });
  const leaves = (/** @type {number} */ n) => Array.from({ length: n }, () => leave());

  /** Спроба, для якої вже збережено n виходів по 1 с. @param {number} n */
  async function attemptWith(n) {
    const c = await course();
    const id = await createAttempt(db, {
      userId: c.student,
      mode: 'mock_test',
      courseId: c.id,
      controlEventId: await createControlEvent(db, c.id, addDays(TODAY(), 7)),
      questionIds: await c.questions('A', 1),
    });
    await sql`
      INSERT INTO attempt_events (attempt_id, client_event_id, type, occurred_at, duration_ms)
      SELECT ${id}, gen_random_uuid(), 'app_background', now(), 1000
      FROM generate_series(1, ${n}::int)`.execute(db);
    await db
      .updateTable('attempts')
      .set({ exit_count: n, away_ms: n * 1000 })
      .where('id', '=', id)
      .execute();
    return {
      post: (/** @type {object[]} */ events) =>
        as(c.student).post(`/attempts/${id}/events`, { events }),
      totals: () =>
        db
          .selectFrom('attempts')
          .select(['exit_count', 'away_ms'])
          .where('id', '=', id)
          .executeTakeFirstOrThrow(),
      ids: async () =>
        (
          await db
            .selectFrom('attempt_events')
            .select('client_event_id')
            .where('attempt_id', '=', id)
            .execute()
        ).map((r) => r.client_event_id),
      live: async () => (await as(c.owner).get(`/courses/${c.id}/live-attempts`)).body.items[0],
    };
  }

  it('stores event 2000, only counts event 2001 and shows the limit to the teacher', async () => {
    const a = await attemptWith(1999);
    expect((await a.live()).eventLimitReached).toBe(false);
    const last = leave();
    expect((await a.post([last])).body).toEqual({ accepted: 1, duplicates: 0, notStored: 0 });
    expect(await a.live()).toMatchObject({ eventLimitReached: true, exitCount: 2000 });

    const over = leave();
    const res = await a.post([over]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accepted: 0, duplicates: 0, notStored: 1 });
    const ids = await a.ids();
    expect(ids).toHaveLength(2000);
    expect(ids).toContain(last.clientEventId);
    expect(ids).not.toContain(over.clientEventId);
  });

  it('an exit after the limit still raises exit_count and away_ms', async () => {
    const a = await attemptWith(2000);
    await a.post([leave({ durationMs: 7000 }), leave({ type: 'screenshot', durationMs: null })]);
    expect(await a.ids()).toHaveLength(2000);
    expect(await a.totals()).toEqual({ exit_count: 2001, away_ms: 2_007_000 });
    expect(await a.live()).toMatchObject({ exitCount: 2001, awayMs: 2_007_000 });
  });

  it('batch across the limit: the first 50 events are stored, all 100 are counted', async () => {
    const a = await attemptWith(1950);
    const batch = leaves(100);
    const res = await a.post(batch);
    const ids = await a.ids();
    expect(ids).toHaveLength(2000);
    const sent = batch.map((e) => e.clientEventId);
    expect(sent.filter((id) => ids.includes(id))).toEqual(sent.slice(0, 50));
    expect(res.body).toEqual({ accepted: 50, duplicates: 0, notStored: 50 });
    expect(await a.totals()).toEqual({ exit_count: 2050, away_ms: 2_050_000 });
  });

  it('parallel batches never exceed the limit and lose no exits', async () => {
    const a = await attemptWith(1950);
    const all = await Promise.all(Array.from({ length: 5 }, () => a.post(leaves(40))));
    expect(await a.ids()).toHaveLength(2000);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const sum = (/** @type {string} */ k) => all.reduce((n, r) => n + r.body[k], 0);
    expect([sum('accepted'), sum('duplicates'), sum('notStored')]).toEqual([50, 0, 150]);
    expect(await a.totals()).toEqual({ exit_count: 2150, away_ms: 2_150_000 });
  });

  it('repeated stored events are not counted again, before and after the limit', async () => {
    const a = await attemptWith(1998);
    const [x, y] = leaves(2);
    const upper = { ...x, clientEventId: x.clientEventId.toUpperCase() };
    expect((await a.post([x, upper])).body).toEqual({ accepted: 1, duplicates: 1, notStored: 0 });
    await a.post([y]);
    const z = leave();
    expect((await a.post([upper, y, z, z])).body).toEqual({
      accepted: 0,
      duplicates: 3,
      notStored: 1,
    });
    expect(await a.totals()).toEqual({ exit_count: 2001, away_ms: 2_001_000 });
  });
});

describe('question retired during an attempt (AF-01F, BR-06)', () => {
  it.each([
    [false, 0.5],
    [true, null],
  ])(
    'voidAnswers = %s: answers before and after the retirement are treated alike, mastery %s',
    async (voidAnswers, expected) => {
      const c = await course();
      const [before, after] = await c.questions('A', 2);
      const attempt = await createAttempt(db, {
        userId: c.student,
        mode: 'practice',
        courseId: c.id,
        questionIds: [before, after],
      });
      expect((await answer(c.student, attempt, before, true)).status).toBe(200);
      for (const id of [before, after])
        expect(
          (
            await as(c.owner).post(`/courses/${c.id}/questions/${id}/retirement`, {
              version: 1,
              voidAnswers,
            })
          ).status,
        ).toBe(204);
      expect((await answer(c.student, attempt, after, false)).status).toBe(200);

      const rows = await db.selectFrom('answers').select('voided').execute();
      expect(rows.map((r) => r.voided)).toEqual([voidAnswers, voidAnswers]);
      const topics = (await as(c.student).get('/me/topics')).body;
      const topic = topics.items.find((/** @type {any} */ t) => t.topicId === c.topic.A);
      expect(topic.mastery).toBe(expected);
    },
  );
});

describe('removal path (SRS-FUN-66, SRS-FUN-67)', () => {
  it('exclusion expires attempts with a stored result and no SM-2 change; the attempt is hidden', async () => {
    const c = await course();
    const a = await c.questions('A', 1);
    const plan = await createAttempt(db, { userId: c.student, mode: 'daily_plan', questionIds: a });
    await answer(c.student, plan, a[0], true);
    const practice = (
      await as(c.student).post('/attempts', {
        mode: 'practice',
        courseId: c.id,
        topicId: c.topic.A,
      })
    ).body.id;

    expect((await as(c.owner).del(`/courses/${c.id}/members/${c.student}`)).status).toBe(204);
    for (const id of [plan, practice]) expect(await attemptStatus(db, id)).toBe('expired');
    const stored = await db
      .selectFrom('attempts')
      .select('result')
      .where('id', '=', plan)
      .executeTakeFirstOrThrow();
    expect(stored.result).toMatchObject({
      correctCount: 1,
      topics: [{ scheduleUpdated: false, ef: null }],
    });
    expect(await reviewStates(c.student)).toEqual([]);
    expect((await as(c.student).get(`/attempts/${practice}`)).status).toBe(404);
    expect((await as(c.student).post(`/attempts/${practice}/completion`)).status).toBe(404);
    expect((await as(c.student).get(`/attempts/${plan}`)).status).toBe(200); // план на день — без курсу
  });
});

describe('progress: GET /me/attempts and GET /me/topics (SRS-FUN-46, SRS-FUN-60)', () => {
  it('history hides attempts of a deleted course (BR-13)', async () => {
    const c = await course();
    const a = await c.questions('A', 2);
    const plan = await createAttempt(db, { userId: c.student, mode: 'daily_plan', questionIds: a });
    const practice = (
      await as(c.student).post('/attempts', {
        mode: 'practice',
        courseId: c.id,
        topicId: c.topic.A,
      })
    ).body;
    expect((await as(c.student).get('/me/attempts?page=1&limit=20')).body.total).toBe(2);
    expect((await as(c.owner).del(`/courses/${c.id}`)).status).toBe(204);
    const history = await as(c.student).get('/me/attempts?page=1&limit=20');
    expect(history.body.total).toBe(1);
    expect(history.body.items.map((/** @type {any} */ x) => x.id)).toEqual([plan]);
    expect((await as(c.student).get(`/attempts/${practice.id}`)).status).toBe(404);
  });

  it('history newest first; topics with mastery, answered, next review', async () => {
    const c = await course();
    const a = await c.questions('A', 4);
    const plan = await createAttempt(db, { userId: c.student, mode: 'daily_plan', questionIds: a });
    for (const [i, q] of a.entries()) await answer(c.student, plan, q, i < 3);
    await as(c.student).post(`/attempts/${plan}/completion`);
    const practice = (
      await as(c.student).post('/attempts', {
        mode: 'practice',
        courseId: c.id,
        topicId: c.topic.A,
      })
    ).body;
    await answer(c.student, practice.id, practice.questions[0].questionId, true);

    const history = await as(c.student).get('/me/attempts?page=1&limit=20');
    expect(history.body).toMatchObject({ page: 1, limit: 20, total: 2 });
    expect(
      history.body.items.map((/** @type {any} */ x) => [
        x.id,
        x.status,
        x.correctCount,
        x.totalQuestions,
      ]),
    ).toEqual([
      [practice.id, 'in_progress', 0, 4],
      [plan, 'finished', 3, 4],
    ]);

    const topics = await as(c.student).get('/me/topics');
    expect(topics.body.items).toEqual([
      expect.objectContaining({
        courseId: c.id,
        courseTitle: 'Бази даних',
        courseCompleted: false,
        topicId: c.topic.A,
        position: 1,
        mastery: 0.8,
        answered: 5,
        nextReview: addDays(TODAY(), 1),
        confirmedAt: null,
      }),
      expect.objectContaining({
        topicId: c.topic.B,
        position: 2,
        mastery: null,
        answered: 0,
        nextReview: null,
      }),
    ]);
    expect((await as(c.owner).get('/me/topics')).body).toEqual({ items: [] });
  });
});
