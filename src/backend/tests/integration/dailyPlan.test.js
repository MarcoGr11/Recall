// Зріз 5 на справжніх PostgreSQL і Redis: HTTP-конвеєр → DailyPlanPrioritizer, TestDeliveryService →
// PgAttemptRepository, PgQuestionReadRepository, PgCourseRepository. Повний цикл плану на день:
// план → старт daily_plan → відповіді → завершення → ReviewState → стан completed → наступний день;
// причини порожнього плану, список підтримки, Avail (SRS-FUN-20, SRS-FUN-21, SRS-FUN-36,
// SRS-FUN-50, SRS-FUN-58; VER-11).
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
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { SESSION_ID, TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';
import {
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
/** @type {import('ioredis').Redis} */ let redis;
/** @type {import('express').Express} */ let app;
/** @type {import('../../src/composition/createCore.js').Core} */ let core;

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  redis = createRedis(TEST_REDIS_URL, () => {});
  const tm = new PgTransactionManager(appDb);
  core = createCore(
    { ...fakeAdapters(), transactionManager: tm, ...createRepositories(tm), logger },
    TEST_CORE_CONFIG,
  );
  app = await createApp({
    core,
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });
});
afterAll(async () => {
  await redis.quit();
  await appDb.destroy();
  await db.destroy();
});
beforeEach(async () => {
  await truncateAll(db);
  await redis.flushdb();
});

/** @param {string} userId */
const as = (userId) => {
  const auth = { Authorization: `Bearer ${issuer.issue(userId, SESSION_ID)}` };
  return {
    get: (/** @type {string} */ p) => request(app).get(`/api/v1${p}`).set(auth),
    post: (/** @type {string} */ p, /** @type {object} */ b = {}) =>
      request(app).post(`/api/v1${p}`).set(auth).send(b),
    del: (/** @type {string} */ p) => request(app).delete(`/api/v1${p}`).set(auth),
  };
};

/** Студент і курси викладача. */
async function world() {
  const owner = await createUser(db, { email: 'teacher@chnu.edu.ua' });
  const student = await createUser(db, { email: 'student@chnu.edu.ua' });
  /**
   * Курс з темами; студент — учасник. @param {string} title @param {string[]} titles
   * @returns {Promise<{ id: string, topic: Record<string, string>,
   *   questions: (t: string, n: number) => Promise<string[]> }>}
   */
  const course = async (title, titles) => {
    const res = await as(owner).post('/courses', {
      title,
      topics: titles.map((t) => ({ title: t })),
    });
    const id = /** @type {string} */ (res.body.id);
    await db
      .insertInto('course_members')
      .values({ course_id: id, user_id: student, role: 'student' })
      .execute();
    const rows = await db
      .selectFrom('topics')
      .select(['id', 'title'])
      .where('course_id', '=', id)
      .execute();
    const topic = Object.fromEntries(rows.map((t) => [t.title, /** @type {string} */ (t.id)]));
    const questions = async (/** @type {string} */ t, /** @type {number} */ n) => {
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
    return { id, topic, questions };
  };
  /** ReviewState студента. @param {string} topicId @param {{ repetitions: number, nextReview: string }} s */
  const review = (topicId, { repetitions, nextReview }) =>
    db
      .insertInto('review_states')
      .values({
        user_id: student,
        topic_id: topicId,
        ef: 2.5,
        interval_days: 1,
        repetitions,
        next_review: nextReview,
        last_quality: 4,
        reviewed_on: addDays(nextReview, -1),
      })
      .execute();
  /** Захід курсу, що охоплює теми. @param {string} courseId @param {string} date @param {string[]} topicIds */
  const event = async (courseId, date, topicIds) => {
    const id = await createControlEvent(db, courseId, date);
    if (topicIds.length)
      await db
        .insertInto('control_event_topics')
        .values(topicIds.map((t) => ({ control_event_id: id, course_id: courseId, topic_id: t })))
        .execute();
    return id;
  };
  return { owner, student, course, review, event };
}

/** Відповідь «Так» (правильна) або «Ні». @param {string} questionId @param {boolean} correct */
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

const picked = (/** @type {any} */ plan) =>
  plan.topics.map((/** @type {any} */ t) => [t.topicTitle, t.list, t.questionCount]);

describe('full cycle: plan → start → answers → finish → ReviewState → completed → next day', () => {
  it('SM-2 moves both topics; the plan is completed today; tomorrow only the new topic returns', async () => {
    const w = await world();
    const c = await w.course('Бази даних', ['Нормалізація', 'Індекси']);
    await c.questions('Нормалізація', 10); // нова тема
    await c.questions('Індекси', 5);
    await w.review(c.topic['Індекси'], { repetitions: 1, nextReview: addDays(TODAY(), -2) });

    const plan = await as(w.student).get('/me/daily-plan');
    expect(plan.status).toBe(200);
    expect(plan.body).toMatchObject({ date: TODAY(), state: 'ready', totalQuestions: 11 });
    expect(plan.body).not.toHaveProperty('reason');
    // Індекси: P = 2, квота 8, пул 5 → залишок 3 переходить до Нормалізації (3 + 3 = 6).
    expect(picked(plan.body)).toEqual([
      ['Індекси', 'active', 5],
      ['Нормалізація', 'active', 6],
    ]);
    expect(plan.body.topics[0]).toMatchObject({
      courseId: c.id,
      priority: 2,
      overdueDays: 2,
      daysToEvent: null,
      nextReview: addDays(TODAY(), -2),
    });

    const start = await as(w.student).post('/attempts', { mode: 'daily_plan' });
    expect(start.status).toBe(201);
    expect(start.body).toMatchObject({ mode: 'daily_plan', courseId: null, status: 'in_progress' });
    expect(start.body.questions).toHaveLength(11);
    const attemptId = start.body.id;
    for (const q of start.body.questions)
      expect(
        (
          await as(w.student).post(`/attempts/${attemptId}/answers`, {
            questionId: q.questionId,
            optionIds: [await option(q.questionId, true)],
          })
        ).status,
      ).toBe(200);
    const done = await as(w.student).post(`/attempts/${attemptId}/completion`);
    expect(done.status).toBe(200);
    expect(done.body.correctCount).toBe(11);

    const byTopic = Object.fromEntries(
      done.body.topics.map((/** @type {any} */ t) => [t.topicId, t]),
    );
    expect(byTopic[c.topic['Нормалізація']]).toMatchObject({
      scheduleUpdated: true,
      repetitions: 1,
      intervalDays: 1,
      nextReview: addDays(TODAY(), 1),
    });
    expect(byTopic[c.topic['Індекси']]).toMatchObject({
      scheduleUpdated: true,
      repetitions: 2,
      intervalDays: 6,
      nextReview: addDays(TODAY(), 6),
    });
    const states = await db
      .selectFrom('review_states')
      .select(['topic_id', 'ef', 'interval_days', 'next_review'])
      .where('user_id', '=', w.student)
      .execute();
    for (const s of states) {
      const r = byTopic[s.topic_id];
      expect(Number(s.ef)).toBe(r.ef);
      expect(s.interval_days).toBe(r.intervalDays);
      expect(Number(s.ef)).toBeGreaterThan(2.5); // q = 5 → EF зростає
    }
    const mine = await as(w.student).get('/me/topics');
    expect(mine.body.items.map((/** @type {any} */ t) => [t.topicTitle, t.nextReview])).toEqual(
      expect.arrayContaining([
        ['Нормалізація', addDays(TODAY(), 1)],
        ['Індекси', addDays(TODAY(), 6)],
      ]),
    );

    // Той самий день: план виконано (GAP-24), повторний старт → plan-empty.
    expect((await as(w.student).get('/me/daily-plan')).body).toEqual({
      date: TODAY(),
      state: 'completed',
      totalQuestions: 0,
      topics: [],
    });
    const again = await as(w.student).post('/attempts', { mode: 'daily_plan' });
    expect(again.status).toBe(422);
    expect(again.body).toMatchObject({ type: '/problems/plan-empty', reason: 'all-done' });

    // Наступного дня: Індекси (interval 6) зникають; Нормалізація (interval 1) повертається з
    // 4 питаннями — 6 питань учорашньої спроби виключено з Avail (LastPlanAttempt).
    const tomorrow = await core.scheduling.dailyPlanPrioritizer.getPlan(
      w.student,
      new Date(Date.now() + 86_400_000),
    );
    expect(tomorrow).toMatchObject({
      date: addDays(TODAY(), 1),
      state: 'ready',
      totalQuestions: 4,
    });
    expect(picked(tomorrow)).toEqual([['Нормалізація', 'active', 4]]);
  });
});

describe('interrupted plan (BR-08)', () => {
  /** Спроба daily_plan з питанням курсу A; студент — учасник курсів A і B, по одному питанню. */
  async function started() {
    const w = await world();
    const [a, b] = [await w.course('A', ['A1']), await w.course('B', ['B1'])];
    await a.questions('A1', 1);
    await b.questions('B1', 1);
    const start = await as(w.student).post('/attempts', { mode: 'daily_plan' });
    expect(start.status).toBe(201);
    expect(start.body.questions).toHaveLength(2);
    return { ...w, a, b, attemptId: start.body.id };
  }

  it('exclusion from a course does not complete the plan: a new plan the same day, same questions', async () => {
    const { owner, student, a, attemptId } = await started();
    expect((await as(owner).del(`/courses/${a.id}/members/${student}`)).status).toBe(204);

    const plan = (await as(student).get('/me/daily-plan')).body;
    expect(plan.state).toBe('ready');
    expect(plan.topics.map((/** @type {any} */ t) => t.topicTitle)).toEqual(['B1']);
    const again = await as(student).post('/attempts', { mode: 'daily_plan' });
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(attemptId);

    await as(student).post(`/attempts/${again.body.id}/completion`);
    expect((await as(student).get('/me/daily-plan')).body.state).toBe('completed');
  });

  it('an attempt expired by the timer still completes the plan', async () => {
    const { student, attemptId } = await started();
    const later = new Date(Date.now() + 2 * 3_600_000);
    expect(await core.testing.attemptService.expireOverdue(later)).toEqual([attemptId]);
    expect((await as(student).get('/me/daily-plan')).body.state).toBe('completed');
  });
});

describe('empty plan reasons (GAP-05, GAP-45) and Avail', () => {
  it('no-courses: GET → 200 empty; start → 422 plan-empty', async () => {
    const w = await world();
    const plan = await as(w.student).get('/me/daily-plan');
    expect(plan.status).toBe(200);
    expect(plan.body).toEqual({
      date: TODAY(),
      state: 'empty',
      reason: 'no-courses',
      totalQuestions: 0,
      topics: [],
    });
    // Курс, де користувач — викладач, не є студентським.
    await w.course('Власний', ['T']);
    await db.deleteFrom('course_members').where('user_id', '=', w.student).execute();
    const start = await as(w.student).post('/attempts', { mode: 'daily_plan' });
    expect(start.status).toBe(422);
    expect(start.body).toMatchObject({ type: '/problems/plan-empty', reason: 'no-courses' });
  });

  it('no-questions: drafts and source_test questions reserved until the event are not available', async () => {
    const w = await world();
    const c = await w.course('Бази даних', ['T']);
    await createQuestion(db, c.id, w.owner, { topicId: c.topic.T }); // draft
    const event = await w.event(c.id, addDays(TODAY(), 2), [c.topic.T]);
    const sourceTestId = await createSourceTest(db, {
      courseId: c.id,
      controlEventId: event,
      uploadedBy: w.owner,
    });
    await createQuestion(db, c.id, w.owner, {
      topicId: c.topic.T,
      status: 'approved',
      sourceTestId,
    });
    expect((await as(w.student).get('/me/daily-plan')).body).toMatchObject({
      state: 'empty',
      reason: 'no-questions',
    });
  });

  it('all-done: questions exist, but no topic is due and no event is near', async () => {
    const w = await world();
    const c = await w.course('Бази даних', ['T']);
    await c.questions('T', 3);
    await w.review(c.topic.T, { repetitions: 2, nextReview: addDays(TODAY(), 4) });
    expect((await as(w.student).get('/me/daily-plan')).body).toMatchObject({
      state: 'empty',
      reason: 'all-done',
    });
  });

  it('questions with wrong answers come first; previously served correct ones last', async () => {
    const w = await world();
    const c = await w.course('Бази даних', ['T']);
    const q = await c.questions('T', 10);
    const practice = await createAttempt(db, {
      userId: w.student,
      mode: 'practice',
      courseId: c.id,
      questionIds: q.slice(0, 3),
      status: 'finished',
    });
    await db
      .insertInto('answers')
      .values(
        q
          .slice(0, 3)
          .map((id, i) => ({ attempt_id: practice, question_id: id, is_correct: i !== 2 })),
      )
      .execute();

    const start = await as(w.student).post('/attempts', { mode: 'daily_plan' });
    expect(start.status).toBe(201);
    const ids = start.body.questions.map((/** @type {any} */ x) => x.questionId);
    expect(ids).toHaveLength(8);
    expect(ids).toContain(q[2]);
    expect(ids).not.toContain(q[0]);
    expect(ids).not.toContain(q[1]);
  });
});

describe('maintenance of completed courses (R2, GAP-27, SRS-FUN-58)', () => {
  it('next to active topics: ≤ 2 maintenance topics × 3 questions; alone: fills the limit', async () => {
    const w = await world();
    const active = await w.course('Мережі', ['Маршрутизація']);
    await active.questions('Маршрутизація', 10);
    await w.event(active.id, addDays(TODAY(), 3), [active.topic['Маршрутизація']]);
    await w.review(active.topic['Маршрутизація'], {
      repetitions: 1,
      nextReview: addDays(TODAY(), -5),
    });

    const done = await w.course('Алгоритми', ['Сортування', 'Графи', 'Хешування']);
    await w.event(done.id, addDays(TODAY(), -1), []);
    for (const [i, t] of ['Сортування', 'Графи', 'Хешування'].entries()) {
      await done.questions(t, 5);
      await w.review(done.topic[t], { repetitions: 2, nextReview: addDays(TODAY(), -10 - i) });
    }

    const plan = (await as(w.student).get('/me/daily-plan')).body;
    expect(picked(plan)).toEqual([
      ['Маршрутизація', 'active', 8],
      ['Сортування', 'maintenance', 3],
      ['Графи', 'maintenance', 3],
    ]);
    expect(plan.topics[0]).toMatchObject({ priority: 8.33, overdueDays: 5, daysToEvent: 3 });
    expect(plan.topics[1]).toMatchObject({ priority: 10, overdueDays: 10, daysToEvent: null });

    // Без активних кандидатів підтримка заповнює весь ліміт.
    await db
      .deleteFrom('course_members')
      .where('course_id', '=', active.id)
      .where('user_id', '=', w.student)
      .execute();
    expect(picked((await as(w.student).get('/me/daily-plan')).body)).toEqual([
      ['Сортування', 'maintenance', 5],
      ['Графи', 'maintenance', 5],
      ['Хешування', 'maintenance', 5],
    ]);
  });
});
