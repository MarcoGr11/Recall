// Зріз 4 «Спроби тесту і SM-2» ↔ docs/api/openapi.yaml (набір перевірок — tests/helpers/slice.js)
// і особливості HTTP-шару зрізу: тіло AttemptCreate з дискримінатором mode, AnswerSubmit,
// AttemptEventBatch, заголовок Location, результат завершеної спроби за схемою Attempt.
// Бізнес-логіку на реальній БД перевіряє tests/integration/attempts.test.js.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../../src/core/errors/index.js';
import { COURSE_ID, createTestApp, signToken, USER_ID } from '../helpers/app.js';
import { assertMatchesContract } from '../helpers/contract.js';
import { operations } from '../helpers/openapi.js';
import { contractSlice } from '../helpers/slice.js';

const ATTEMPT_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8aa1';
const TOPIC_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a94';
const QUESTION_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a96';
const OPTION_A = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8ab1';
const OPTION_B = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8ab2';
const EVENT_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8ac1';
const AT = '2026-12-08T09:15:00.000Z';
const DEADLINE = '2026-12-08T09:17:00.000Z';

const ATTEMPT = {
  id: ATTEMPT_ID,
  mode: 'practice',
  status: 'in_progress',
  courseId: COURSE_ID,
  controlEventId: null,
  startedAt: AT,
  deadlineAt: DEADLINE,
  finishedAt: null,
  questions: [
    {
      questionId: QUESTION_ID,
      topicId: TOPIC_ID,
      position: 1,
      type: 'single',
      stem: 'Що вимагає 3НФ?',
      options: [
        { id: OPTION_B, text: 'Немає повторюваних груп' },
        { id: OPTION_A, text: 'Немає транзитивних залежностей' },
      ],
    },
  ],
  answers: [],
};
const RESULT = {
  correctCount: 1,
  totalQuestions: 1,
  topics: [
    {
      topicId: TOPIC_ID,
      correct: 1,
      total: 1,
      quality: 4,
      scheduleUpdated: false,
      ef: null,
      intervalDays: null,
      repetitions: null,
      nextReview: null,
    },
  ],
  review: [
    {
      questionId: QUESTION_ID,
      selectedOptionIds: [OPTION_A],
      correctOptionIds: [OPTION_A],
      explanation: 'Третя нормальна форма усуває транзитивні залежності.',
    },
  ],
};
const A = `/attempts/${ATTEMPT_ID}`;

/** @type {import('../helpers/slice.js').Slice} */
const SLICE = {
  startAttempt: {
    method: 'post',
    path: '/attempts',
    body: { mode: 'practice', courseId: COURSE_ID, topicId: TOPIC_ID },
    service: 'testDeliveryService',
    fn: 'start',
    result: ATTEMPT,
    errors: {
      403: ['forbidden'],
      404: ['not-found'],
      409: ['attempt-in-progress'],
      422: ['insufficient-question-pool', 'invalid-reference', 'plan-empty'],
    },
  },
  getAttempt: {
    method: 'get',
    path: A,
    service: 'attemptService',
    fn: 'get',
    result: ATTEMPT,
    errors: { 404: ['not-found'] },
    // 403 — роль student перевіряє сервіс; власна спроба належить студенту курсу.
    reserved: [403],
  },
  submitAnswer: {
    method: 'post',
    path: `${A}/answers`,
    body: { questionId: QUESTION_ID, optionIds: [OPTION_A] },
    service: 'attemptService',
    fn: 'submitAnswer',
    result: {
      questionId: QUESTION_ID,
      optionIds: [OPTION_A],
      answeredAt: AT,
      answeredCount: 1,
      totalQuestions: 1,
    },
    errors: {
      400: ['validation-error'],
      404: ['not-found'],
      409: ['attempt-finished'],
      422: ['attempt-expired', 'option-not-in-question'],
    },
    reserved: [403],
  },
  finishAttempt: {
    method: 'post',
    path: `${A}/completion`,
    service: 'attemptService',
    fn: 'finish',
    result: RESULT,
    errors: { 404: ['not-found'] },
    reserved: [403],
  },
  recordAttemptEvents: {
    method: 'post',
    path: `${A}/events`,
    body: {
      events: [
        { clientEventId: EVENT_ID, type: 'app_background', occurredAt: AT, durationMs: null },
      ],
    },
    service: 'antiCheatEventService',
    fn: 'record',
    result: { accepted: 1, duplicates: 0 },
    errors: { 400: ['validation-error'], 404: ['not-found'], 409: ['attempt-finished'] },
    reserved: [403],
  },
  listMyAttempts: {
    method: 'get',
    path: '/me/attempts',
    query: '?page=1&limit=20',
    service: 'attemptService',
    fn: 'listMine',
    result: {
      items: [
        {
          id: ATTEMPT_ID,
          mode: 'practice',
          status: 'finished',
          courseId: COURSE_ID,
          controlEventId: null,
          startedAt: AT,
          finishedAt: DEADLINE,
          totalQuestions: 1,
          correctCount: 1,
        },
      ],
      page: 1,
      limit: 20,
      total: 1,
    },
  },
  listMyTopics: {
    method: 'get',
    path: '/me/topics',
    service: 'masteryService',
    fn: 'listMyTopics',
    result: {
      items: [
        {
          courseId: COURSE_ID,
          courseTitle: 'Бази даних',
          courseCompleted: false,
          topicId: TOPIC_ID,
          topicTitle: 'Нормалізація',
          position: 1,
          mastery: 0.7,
          answered: 12,
          nextReview: '2026-12-14',
          confirmedAt: null,
        },
      ],
    },
  },
};

const { send, appWith, describeOperations } = contractSlice(SLICE);

describe('slice operations are covered', () => {
  it('every operation of the slice is in openapi.yaml', () => {
    const ids = operations().map((o) => o.operationId);
    expect(Object.keys(SLICE).filter((id) => !ids.includes(id))).toEqual([]);
  });
});

describeOperations();

const op = (/** @type {string} */ id) =>
  /** @type {any} */ (operations().find((o) => o.operationId === id));

describe('HTTP layer of the slice', () => {
  it('startAttempt: 201 with Location; the service gets sub and the body', async () => {
    /** @type {any[]} */
    const calls = [];
    const app = await appWith('startAttempt', async (...args) => {
      calls.push(args);
      return ATTEMPT;
    });
    const res = await send(app, 'startAttempt');
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/v1/attempts/${ATTEMPT_ID}`);
    expect(calls).toEqual([[USER_ID, SLICE.startAttempt.body]]);
  });

  it('startAttempt daily_plan: body without course → service; plan-empty carries reason', async () => {
    /** @type {any[]} */
    const calls = [];
    const plan = { ...ATTEMPT, mode: 'daily_plan', courseId: null };
    const ok = await send(
      await appWith('startAttempt', async (...args) => {
        calls.push(args);
        return plan;
      }),
      'startAttempt',
      { body: { mode: 'daily_plan' } },
    );
    expect(ok.status).toBe(201);
    assertMatchesContract(op('startAttempt'), ok);
    expect(calls).toEqual([[USER_ID, { mode: 'daily_plan' }]]);

    const empty = await send(
      await appWith('startAttempt', async () => {
        throw new DomainError('plan-empty', { extensions: { reason: 'all-done' } });
      }),
      'startAttempt',
      { body: { mode: 'daily_plan' } },
    );
    expect(empty.status).toBe(422);
    expect(empty.body).toMatchObject({ type: '/problems/plan-empty', reason: 'all-done' });
    assertMatchesContract(op('startAttempt'), empty);
  });

  it.each([
    [{ mode: 'practice', courseId: COURSE_ID }],
    [{ mode: 'practice', courseId: COURSE_ID, topicId: TOPIC_ID, controlEventId: TOPIC_ID }],
    [{ mode: 'daily_plan', courseId: COURSE_ID }],
    [{ mode: 'mock_test', courseId: COURSE_ID }],
    [{ mode: 'exam' }],
  ])('AttemptCreate %j → 400', async (body) => {
    const res = await send(await appWith('startAttempt', async () => ATTEMPT), 'startAttempt', {
      body,
    });
    expect(res.status).toBe(400);
  });

  it('AnswerSubmit: repeated option ids, empty and > 8 options → 400', async () => {
    const app = await appWith('submitAnswer', async () => ({}));
    for (const optionIds of [[OPTION_A, OPTION_A], [], Array(9).fill(OPTION_A)])
      expect(
        (await send(app, 'submitAnswer', { body: { questionId: QUESTION_ID, optionIds } })).status,
      ).toBe(400);
  });

  it('AttemptEventBatch: empty body and totals over the limits → 400; totals alone → 200', async () => {
    const app = await appWith('recordAttemptEvents', async () => ({ accepted: 0, duplicates: 0 }));
    const post = (/** @type {object} */ body) => send(app, 'recordAttemptEvents', { body });
    expect((await post({})).status).toBe(400);
    expect((await post({ totals: { exitCount: 1001, awayMs: 0 } })).status).toBe(400);
    expect((await post({ totals: { exitCount: 1, awayMs: 86_400_001 } })).status).toBe(400);
    expect((await post({ totals: { exitCount: 2, awayMs: 4000 } })).status).toBe(200);
  });

  it('finished attempt with result and answers matches the Attempt schema', async () => {
    const finished = {
      ...ATTEMPT,
      status: 'finished',
      finishedAt: DEADLINE,
      answers: [{ questionId: QUESTION_ID, optionIds: [OPTION_A], answeredAt: AT }],
      result: RESULT,
    };
    const res = await request(
      await createTestApp({ attemptService: { get: async () => finished } }),
    )
      .get(`/api/v1${A}`)
      .set('Authorization', `Bearer ${signToken()}`);
    expect(res.status).toBe(200);
    assertMatchesContract(op('getAttempt'), res);
  });

  it('mock_test result has topics without review', async () => {
    const { review: _review, ...topicsOnly } = RESULT;
    const res = await send(await appWith('finishAttempt', async () => topicsOnly), 'finishAttempt');
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('review');
    assertMatchesContract(op('finishAttempt'), res);
  });
});
