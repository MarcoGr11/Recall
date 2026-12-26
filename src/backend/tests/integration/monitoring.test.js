// Зріз 7 на справжніх PostgreSQL (роль recall_app) і Redis: теплова карта (SRS-FUN-46,
// SRS-FUN-58, SRS-FUN-76) з перевіркою «кількість запитів не залежить від кількості студентів»,
// знімок активних спроб (SRS-FUN-71, SRS-FUN-39), публікація події лише після COMMIT і її
// відсутність при ROLLBACK (Observer, §2.1.2), підтвердження і відкликання засвоєння
// (SRS-FUN-47, SRS-FUN-68), експорт CSV (SRS-FUN-74). Замір p95 — tests/perf/heatmap.perf.js.
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { createApp } from '../../src/inbound/http/app.js';
import {
  createTokenIssuer,
  createTokenVerifier,
} from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { SESSION_ID, TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { freshSchema, TEST_DB, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';
import {
  createAttempt,
  createControlEvent,
  createQuestion,
  createUser,
} from '../helpers/factory.js';
import { seedHeatmapCourse } from '../helpers/heatmap.js';

const issuer = createTokenIssuer(TEST_ENV);
const logger = createLogger({ name: 'test', level: 'silent' });

/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {import('ioredis').Redis} */ let redis;
/** Кількість SQL-запитів застосунку (журнал Kysely). */
let queries = 0;

beforeAll(async () => {
  db = await freshSchema();
  appDb = new Kysely({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: TEST_DB.app, max: 2 }),
    }),
    log: (e) => {
      if (e.level === 'query') queries++;
    },
  });
  redis = createRedis(TEST_REDIS_URL, () => {});
});
afterAll(async () => {
  await redis.quit();
  await Promise.all([appDb.destroy(), db.destroy()]);
});
beforeEach(async () => {
  await truncateAll(db);
  await redis.flushdb();
});

/** Backend API з роллю recall_app; repos — для підміни репозиторію в тесті ROLLBACK. */
async function api(/** @type {(r: any) => any} */ patch = (r) => r) {
  const tm = new PgTransactionManager(appDb);
  const core = createCore(
    { ...fakeAdapters(), transactionManager: tm, ...patch(createRepositories(tm)), logger },
    TEST_CORE_CONFIG,
  );
  const app = await createApp({
    core,
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });
  return { app, core };
}

/** @param {import('express').Express} app @param {string} userId */
const as = (app, userId) => {
  const auth = { Authorization: `Bearer ${issuer.issue(userId, SESSION_ID)}` };
  return {
    get: (/** @type {string} */ p) => request(app).get(`/api/v1${p}`).set(auth),
    put: (/** @type {string} */ p) => request(app).put(`/api/v1${p}`).set(auth),
    del: (/** @type {string} */ p) => request(app).delete(`/api/v1${p}`).set(auth),
    post: (/** @type {string} */ p, /** @type {object} */ b) =>
      request(app).post(`/api/v1${p}`).set(auth).send(b),
  };
};

/** Курс з темами A, B, власником, співвикладачем і двома студентами. @param {import('express').Express} app */
async function course(app, title = 'Бази даних') {
  const n = crypto.randomUUID().slice(0, 8);
  const owner = await createUser(db, { email: `owner-${n}@chnu.edu.ua` });
  const co = await createUser(db, { email: `co-${n}@chnu.edu.ua` });
  const student = await createUser(db, { email: `olena-${n}@chnu.edu.ua`, displayName: 'Олена' });
  const peer = await createUser(db, { email: `petro-${n}@chnu.edu.ua`, displayName: 'Петро' });
  const res = await as(app, owner).post('/courses', {
    title,
    topics: [{ title: 'A' }, { title: 'B' }],
  });
  const id = /** @type {string} */ (res.body.id);
  await db
    .insertInto('course_members')
    .values([
      { course_id: id, user_id: co, role: 'co_instructor' },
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
  const question = (/** @type {'A' | 'B'} */ t) =>
    createQuestion(db, id, owner, { topicId: topic[t], status: 'approved' });
  return { owner, co, student, peer, id, topic, question };
}

/** @param {string} questionId @param {boolean} correct */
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

/** Відповідь студента через HTTP. */
const answer = async (
  /** @type {ReturnType<typeof as>} */ client,
  /** @type {string} */ attemptId,
  /** @type {string} */ questionId,
  /** @type {boolean} */ correct,
) =>
  client.post(`/attempts/${attemptId}/answers`, {
    questionId,
    optionIds: [await option(questionId, correct)],
  });

describe('heatmap (SRS-FUN-46, SRS-FUN-76)', () => {
  it('students only, email, mastery without voided, lastActivityAt with voided, archived topics, confirmation', async () => {
    const { app } = await api();
    const c = await course(app);
    for (let i = 0; i < 3; i++) await c.question('A');
    const s = as(app, c.student);
    const start = await s.post('/attempts', {
      mode: 'practice',
      courseId: c.id,
      topicId: c.topic.A,
    });
    const attemptId = start.body.id;
    for (const [i, q] of start.body.questions.entries())
      await answer(s, attemptId, q.questionId, i !== 1);
    // Остання відповідь вилучена (voided): не входить у засвоєння, але є активністю.
    const last = await db
      .selectFrom('answers')
      .select(['id', 'answered_at'])
      .where('attempt_id', '=', attemptId)
      .orderBy('answered_at', 'desc')
      .executeTakeFirstOrThrow();
    await db.updateTable('answers').set({ voided: true }).where('id', '=', last.id).execute();
    await as(app, c.owner).put(
      `/courses/${c.id}/members/${c.student}/mastery-confirmations/${c.topic.A}`,
    );
    await db
      .updateTable('topics')
      .set({ archived_at: new Date() })
      .where('id', '=', c.topic.B)
      .execute();

    const res = await as(app, c.co).get(`/courses/${c.id}/heatmap`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.topics.map((/** @type {any} */ t) => [t.title, t.archivedAt !== null])).toEqual(
      [
        ['A', false],
        ['B', true],
      ],
    );
    const [olena, petro] = res.body.items;
    expect(olena).toMatchObject({
      userId: c.student,
      displayName: 'Олена',
      email: expect.stringMatching(/^olena-/),
    });
    expect(new Date(olena.lastActivityAt).getTime()).toBe(last.answered_at.getTime());
    // Невилучені: правильна + неправильна (друга відповідь) → 0,5.
    const answers = await db
      .selectFrom('answers')
      .select(['is_correct', 'voided'])
      .where('attempt_id', '=', attemptId)
      .execute();
    const kept = answers.filter((a) => !a.voided);
    expect(olena.cells[0]).toEqual({
      topicId: c.topic.A,
      mastery: kept.filter((a) => a.is_correct).length / kept.length,
      answered: kept.length,
      confirmed: true,
    });
    expect(olena.cells[1]).toEqual({
      topicId: c.topic.B,
      mastery: null,
      answered: 0,
      confirmed: false,
    });
    expect(petro).toMatchObject({ displayName: 'Петро', lastActivityAt: null });
    expect(res.body.items.map((/** @type {any} */ r) => r.userId)).not.toContain(c.co);

    const csv = await as(app, c.owner).get(`/courses/${c.id}/heatmap-export`);
    expect(csv.text.split('\r\n')[0]).toBe('﻿displayName,email,lastActivityAt,A');
  });

  it('student of the course → 403; page beyond the last → empty items with total', async () => {
    const { app } = await api();
    const c = await course(app);
    expect((await as(app, c.student).get(`/courses/${c.id}/heatmap`)).status).toBe(403);
    const far = await as(app, c.owner).get(`/courses/${c.id}/heatmap?page=5&limit=1`);
    expect(far.body).toMatchObject({ items: [], total: 2, page: 5, limit: 1 });
  });

  it('no N+1: the same number of SQL queries for 2 and 30 students', async () => {
    const { app } = await api();
    const small = await seedHeatmapCourse(db, { students: 2, topics: 10, answers: 10 });
    const big = await seedHeatmapCourse(db, { students: 30, topics: 10, answers: 10 });
    const count = async (/** @type {{ courseId: string, ownerId: string }} */ s) => {
      await as(app, s.ownerId).get(`/courses/${s.courseId}/heatmap?limit=100`); // прогрів
      queries = 0;
      const res = await as(app, s.ownerId).get(`/courses/${s.courseId}/heatmap?limit=100`);
      expect(res.status).toBe(200);
      return { queries, rows: res.body.items.length };
    };
    const a = await count(small);
    const b = await count(big);
    expect([a.rows, b.rows]).toEqual([2, 30]);
    expect(b.queries).toBe(a.queries);
    expect(b.queries).toBeLessThanOrEqual(5); // доступ, курс, теми, карта
  });
});

describe('live attempts snapshot (SRS-FUN-71, SRS-FUN-39)', () => {
  it('in-progress attempts of the course with answers of this course and the exit aggregate', async () => {
    const { app } = await api();
    const c = await course(app);
    const other = await course(app, 'Алгоритми');
    for (let i = 0; i < 2; i++) await c.question('A');
    const s = as(app, c.student);
    const start = await s.post('/attempts', {
      mode: 'practice',
      courseId: c.id,
      topicId: c.topic.A,
    });
    const [q1, q2] = start.body.questions;
    await answer(s, start.body.id, q1.questionId, true);
    await answer(s, start.body.id, q2.questionId, false);
    await s.post(`/attempts/${start.body.id}/events`, { totals: { exitCount: 2, awayMs: 5000 } });

    // daily_plan з питаннями двох курсів: відповіді іншого курсу не враховуються.
    const mine = await c.question('B');
    const foreign = await other.question('A');
    await db
      .insertInto('course_members')
      .values({ course_id: other.id, user_id: c.peer, role: 'student' })
      .execute();
    const plan = await createAttempt(db, {
      userId: c.peer,
      mode: 'daily_plan',
      questionIds: [mine, foreign],
    });
    await db
      .insertInto('answers')
      .values([
        { attempt_id: plan, question_id: mine, is_correct: true },
        { attempt_id: plan, question_id: foreign, is_correct: true },
      ])
      .execute();
    // Завершена і прострочена спроби не входять у знімок.
    await createAttempt(db, {
      userId: c.peer,
      mode: 'practice',
      courseId: c.id,
      questionIds: [mine],
      status: 'finished',
    });

    const res = await as(app, c.owner).get(`/courses/${c.id}/live-attempts`);
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({
        attemptId: plan,
        userId: c.peer,
        mode: 'daily_plan',
        answered: 1,
        correct: 1,
        exitCount: 0,
      }),
      expect.objectContaining({
        attemptId: start.body.id,
        userId: c.student,
        displayName: 'Олена',
        email: expect.stringMatching(/^olena-/),
        mode: 'practice',
        answered: 2,
        correct: 1,
        exitCount: 2,
        awayMs: 5000,
        eventLimitReached: false,
      }),
    ]);
    const otherRes = await as(app, other.owner).get(`/courses/${other.id}/live-attempts`);
    expect(otherRes.body.items).toEqual([
      expect.objectContaining({ attemptId: plan, answered: 1 }),
    ]);
  });
});

describe('Observer: emit only after COMMIT (§2.1.2)', () => {
  it('attempt.answered is published after COMMIT: the answer is already visible to another connection', async () => {
    const { app, core } = await api();
    const c = await course(app);
    await c.question('A');
    const s = as(app, c.student);
    const start = await s.post('/attempts', {
      mode: 'practice',
      courseId: c.id,
      topicId: c.topic.A,
    });
    /** @type {Promise<number>[]} */
    const seen = [];
    core.monitoring.progressPublisher.on('attempt.answered', ({ attemptId }) =>
      seen.push(
        db
          .selectFrom('answers')
          .select('id')
          .where('attempt_id', '=', attemptId)
          .execute()
          .then((r) => r.length),
      ),
    );
    await answer(s, start.body.id, start.body.questions[0].questionId, true);
    expect(await Promise.all(seen)).toEqual([1]);
  });

  it('ROLLBACK: failure after the write → no event and no answer', async () => {
    const { app, core } = await api((repos) => {
      const real = repos.attemptRepository.upsertAnswer.bind(repos.attemptRepository);
      repos.attemptRepository.upsertAnswer = async (/** @type {any} */ a) => {
        await real(a);
        throw new Error('connection terminated');
      };
      return repos;
    });
    const c = await course(app);
    await c.question('A');
    const s = as(app, c.student);
    const start = await s.post('/attempts', {
      mode: 'practice',
      courseId: c.id,
      topicId: c.topic.A,
    });
    /** @type {string[]} */
    const events = [];
    core.monitoring.progressPublisher.on('attempt.answered', () => events.push('answered'));
    const res = await answer(s, start.body.id, start.body.questions[0].questionId, true);
    expect(res.status).toBe(500);
    await new Promise((r) => setImmediate(r));
    expect(events).toEqual([]);
    expect(await db.selectFrom('answers').select('id').execute()).toEqual([]);
  });
});

describe('mastery confirmation (SRS-FUN-47, SRS-FUN-68, SRS-FUN-12)', () => {
  it('PUT 201 → PUT 200 → visible in /me/topics → DELETE 204 → DELETE 404; audit confirm and revoke', async () => {
    const { app } = await api();
    const c = await course(app);
    const url = `/courses/${c.id}/members/${c.student}/mastery-confirmations/${c.topic.A}`;
    const created = await as(app, c.co).put(url);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      userId: c.student,
      topicId: c.topic.A,
      confirmedBy: c.co,
    });
    const again = await as(app, c.owner).put(url);
    expect(again.status).toBe(200);
    expect(again.body.confirmedBy).toBe(c.co);

    const mine = await as(app, c.student).get('/me/topics');
    const a = mine.body.items.find((/** @type {any} */ t) => t.topicId === c.topic.A);
    expect(a.confirmedAt).toBe(created.body.confirmedAt);

    expect((await as(app, c.owner).del(url)).status).toBe(204);
    expect((await as(app, c.owner).del(url)).status).toBe(404);
    const audit = await db
      .selectFrom('audit_log')
      .select(['action', 'actor_id', 'entity_id'])
      .where('entity', '=', 'mastery')
      .orderBy('at')
      .execute();
    expect(audit).toEqual([
      { action: 'confirm', actor_id: c.co, entity_id: c.student },
      { action: 'revoke', actor_id: c.owner, entity_id: c.student },
    ]);
  });

  it('co-instructor as target or foreign topic → 404; completed course → 409; student → 403', async () => {
    const { app } = await api();
    const c = await course(app);
    const other = await course(app, 'Алгоритми');
    const base = `/courses/${c.id}/members`;
    expect(
      (await as(app, c.owner).put(`${base}/${c.co}/mastery-confirmations/${c.topic.A}`)).status,
    ).toBe(404);
    expect(
      (await as(app, c.owner).put(`${base}/${c.student}/mastery-confirmations/${other.topic.A}`))
        .status,
    ).toBe(404);
    expect(
      (await as(app, c.student).put(`${base}/${c.peer}/mastery-confirmations/${c.topic.A}`)).status,
    ).toBe(403);
    await createControlEvent(db, c.id, '2026-01-15');
    const done = await as(app, c.owner).put(
      `${base}/${c.student}/mastery-confirmations/${c.topic.A}`,
    );
    expect(done.status).toBe(409);
    expect(done.body.type).toBe('/problems/course-completed');
    const map = await as(app, c.owner).get(`/courses/${c.id}/heatmap`);
    expect(map.body.completed).toBe(true);
  });
});
