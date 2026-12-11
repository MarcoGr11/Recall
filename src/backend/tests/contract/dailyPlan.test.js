// Зріз 5 «План на день» ↔ docs/api/openapi.yaml (набір перевірок — tests/helpers/slice.js):
// стани ready, completed, empty з reason. Старт daily_plan і plan-empty — tests/contract/attempts.test.js;
// бізнес-логіку на реальній БД перевіряє tests/integration/dailyPlan.test.js.
import { describe, expect, it } from 'vitest';
import { COURSE_ID, USER_ID } from '../helpers/app.js';
import { assertMatchesContract } from '../helpers/contract.js';
import { operations } from '../helpers/openapi.js';
import { contractSlice } from '../helpers/slice.js';

const TOPIC_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a94';
const READY = {
  date: '2026-12-08',
  state: 'ready',
  totalQuestions: 8,
  topics: [
    {
      courseId: COURSE_ID,
      topicId: TOPIC_ID,
      topicTitle: 'Нормалізація',
      list: 'active',
      priority: 8.33,
      overdueDays: 5,
      daysToEvent: 3,
      questionCount: 8,
      nextReview: '2026-12-03',
    },
  ],
};

/** @type {import('../helpers/slice.js').Slice} */
const SLICE = {
  getDailyPlan: {
    method: 'get',
    path: '/me/daily-plan',
    service: 'dailyPlanPrioritizer',
    fn: 'getPlan',
    result: READY,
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

describe('HTTP layer of the slice', () => {
  const op = /** @type {any} */ (operations().find((o) => o.operationId === 'getDailyPlan'));

  it.each([
    [{ date: '2026-12-08', state: 'completed', totalQuestions: 0, topics: [] }],
    [{ date: '2026-12-08', state: 'empty', reason: 'no-courses', totalQuestions: 0, topics: [] }],
    [{ date: '2026-12-08', state: 'empty', reason: 'all-done', totalQuestions: 0, topics: [] }],
    [{ ...READY, topics: [{ ...READY.topics[0], list: 'maintenance', daysToEvent: null }] }],
  ])('%j matches DailyPlan', async (plan) => {
    /** @type {any[]} */
    const calls = [];
    const res = await send(
      await appWith('getDailyPlan', async (...args) => {
        calls.push(args);
        return plan;
      }),
      'getDailyPlan',
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual(plan);
    assertMatchesContract(op, res);
    expect(calls).toEqual([[USER_ID]]);
  });
});
