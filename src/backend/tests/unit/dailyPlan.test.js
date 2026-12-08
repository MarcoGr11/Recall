// Зріз 5 «План на день»: чиста функція PlanAllocator (§2.8.2, SRS-FUN-20, SRS-FUN-21,
// SRS-FUN-50, SRS-FUN-58) на тест-кейсах VER-11 (П-1, П-2, П-3, П-4, П-6, R2) у формі
// «вхід → вибрані теми → кількість питань» і граничних випадках.
import { describe, expect, it } from 'vitest';
import { addDays } from '../../src/core/domain/sm2.js';
import {
  allocate,
  allocatePlan,
  daysBetween,
  priority,
} from '../../src/core/domain/planAllocator.js';

const TODAY = '2026-12-08';
const day = (/** @type {number} */ n) => addDays(TODAY, n);
const ids = (/** @type {string} */ prefix, /** @type {number} */ n) =>
  Array.from({ length: n }, (_, i) => `${prefix}-q${i + 1}`);

/**
 * Тема курсу: за замовчуванням активний курс, нова тема (без ReviewState), 10 доступних питань.
 * @param {string} id @param {Partial<import('../../src/core/domain/planAllocator.js').PlanTopicInput>} [o]
 * @returns {import('../../src/core/domain/planAllocator.js').PlanTopicInput}
 */
const topic = (id, o = {}) => ({
  topicId: id,
  courseId: o.courseId ?? 'course-A',
  topicTitle: id,
  position: 1,
  courseCreatedAt: '2026-09-01T00:00:00.000Z',
  courseCompleted: false,
  nextReview: null,
  mastery: null,
  eventDates: [],
  available: ids(id, 10),
  ...o,
});

/** Вибрані теми і кількість питань: [[topicId, questionCount], …]. */
const picked = (/** @type {ReturnType<typeof allocatePlan>} */ plan) =>
  plan.topics.map((t) => [t.topicId, t.questionCount]);

describe('priority and Allocate (§2.8.2)', () => {
  it.each([
    [{ dOverdue: 0, dEvent: null }, 0],
    [{ dOverdue: 3, dEvent: 5 }, 5],
    [{ dOverdue: 40, dEvent: null }, 10],
    [{ dOverdue: 5, dEvent: 3 }, 5 + 10 / 3],
    [{ dOverdue: 0, dEvent: 0 }, 10],
    [{ dOverdue: -4, dEvent: 1 }, 10],
  ])('P(%j) = %f', (input, p) => expect(priority(input)).toBeCloseTo(p));

  it.each([
    // [P тем, ліміт, квоти]
    [[10, 10, 10, 2, 2, 2, 2, 2], 30, [5, 5, 5, 3, 3, 3, 3, 3]], // П-3
    [[0, 0, 0], 30, [8, 8, 8]], // ΣP = 0 → рівномірно, межа qMax
    [[1, 1, 1, 1, 1, 1, 1, 1], 30, [4, 4, 4, 4, 4, 4, 3, 3]], // надлишок — з останніх
    [[10, 10], 6, [3, 3]], // список підтримки: рівно по 3
    [[10, 1, 1, 1], 24, [8, 3, 3, 3]],
  ])('Allocate(%j, %i) → %j', (p, lim, quota) => expect(allocate(p, lim)).toEqual(quota));

  it('daysBetween over month boundaries', () => {
    expect(daysBetween('2027-01-02', '2026-12-30')).toBe(3);
    expect(daysBetween(TODAY, TODAY)).toBe(0);
  });
});

describe('VER-11 cases', () => {
  it('П-1: 5 courses × 12 new topics, module of A in 10 days, questions only in А1–А8 → А1–А3 × 8 = 24', () => {
    const topics = ['A', 'B', 'C', 'D', 'E'].flatMap((c) =>
      Array.from({ length: 12 }, (_, i) =>
        topic(`${c}${i + 1}`, {
          courseId: `course-${c}`,
          courseCreatedAt: `2026-09-0${c.charCodeAt(0) - 64}T00:00:00.000Z`,
          position: i + 1,
          eventDates: c === 'A' && i < 4 ? [day(10)] : [],
          available: c === 'A' && i < 8 ? ids(`${c}${i + 1}`, 10) : [],
        }),
      ),
    );
    const plan = allocatePlan({ today: TODAY, topics });
    expect(picked(plan)).toEqual([
      ['A1', 8],
      ['A2', 8],
      ['A3', 8],
    ]);
    expect(plan).toMatchObject({ state: 'ready', totalQuestions: 24 });
    expect(plan.topics[0]).toMatchObject({
      list: 'active',
      priority: 1,
      daysToEvent: 10,
      nextReview: null,
    });

    // Варіант: питання лише в А5–А8 (без заходу) → А5–А7 × 8, не 422.
    const late = topics.map((t) => ({
      ...t,
      available: /^A[5-8]$/.test(t.topicId) ? ids(t.topicId, 10) : [],
    }));
    expect(picked(allocatePlan({ today: TODAY, topics: late }))).toEqual([
      ['A5', 8],
      ['A6', 8],
      ['A7', 8],
    ]);
  });

  it('П-2: after a 2-month break X (exam in 3 days) is in the plan next to Z; maintenance ≤ 2 topics, ≤ 6 questions', () => {
    const topics = [
      topic('X', { nextReview: day(-5), eventDates: [day(3)], position: 1 }),
      topic('Z', { nextReview: day(-40), position: 2 }),
      ...Array.from({ length: 20 }, (_, i) =>
        topic(`Y${i + 1}`, {
          courseId: 'course-B',
          courseCompleted: true,
          nextReview: day(-30 - i),
          position: i + 1,
          eventDates: [day(-60)],
        }),
      ),
    ];
    const plan = allocatePlan({ today: TODAY, topics });
    expect(picked(plan)).toEqual([
      ['Z', 8],
      ['X', 8],
      ['Y1', 3],
      ['Y2', 3],
    ]);
    expect(plan.topics.map((t) => [t.list, t.priority, t.overdueDays])).toEqual([
      ['active', 10, 40],
      ['active', 8.33, 5],
      ['maintenance', 10, 30],
      ['maintenance', 10, 31],
    ]);
    expect(plan.totalQuestions).toBe(22);
  });

  it('П-3: 3 topics with exam tomorrow (P = 10) and 12 overdue (P = 2) → k = 8, quotas 5, 5, 5 and 5 × 3 = 30', () => {
    const topics = [
      ...['E1', 'E2', 'E3'].map((id, i) =>
        topic(id, { nextReview: TODAY, eventDates: [day(1)], position: i + 1 }),
      ),
      ...Array.from({ length: 12 }, (_, i) =>
        topic(`O${i + 1}`, { nextReview: day(-2), position: 10 + i }),
      ),
    ];
    const plan = allocatePlan({ today: TODAY, topics });
    expect(picked(plan)).toEqual([
      ['E1', 5],
      ['E2', 5],
      ['E3', 5],
      ['O1', 3],
      ['O2', 3],
      ['O3', 3],
      ['O4', 3],
      ['O5', 3],
    ]);
    expect(plan.totalQuestions).toBe(30);
  });

  it('П-4: no available questions → not a candidate; a short pool passes its remainder on', () => {
    const topics = Array.from({ length: 9 }, (_, i) =>
      topic(`T${i + 1}`, {
        nextReview: TODAY,
        position: i + 1,
        // T1 — усі питання в попередній спробі daily_plan; T2 — лише 1 доступне.
        available: i === 0 ? [] : i === 1 ? ['T2-q1'] : ids(`T${i + 1}`, 10),
      }),
    );
    const plan = allocatePlan({ today: TODAY, topics });
    // 8 кандидатів з P = 0 → квоти 4 × 6 і 3 × 2; T2 бере 1, T3 — 4 + 3 = 7.
    expect(picked(plan)).toEqual([
      ['T2', 1],
      ['T3', 7],
      ['T4', 4],
      ['T5', 4],
      ['T6', 4],
      ['T7', 4],
      ['T8', 3],
      ['T9', 3],
    ]);
    expect(plan.totalQuestions).toBe(30);
    expect(plan.topics[0].questionIds).toEqual(['T2-q1']);
  });

  it('П-6: mastery over the last 10 answers 0.7 (< 0.8) with exam in 5 days → candidate; 0.8 → not', () => {
    const base = { nextReview: day(3), eventDates: [day(5)] };
    const plan = allocatePlan({
      today: TODAY,
      topics: [
        topic('weak', { ...base, mastery: 0.7 }),
        topic('strong', { ...base, mastery: 0.8 }),
      ],
    });
    expect(picked(plan)).toEqual([['weak', 8]]);
    expect(plan.topics[0]).toMatchObject({ priority: 2, overdueDays: 0, daysToEvent: 5 });
  });

  describe('R2: maintenance of completed courses', () => {
    const done = (/** @type {string} */ id, /** @type {object} */ o = {}) =>
      topic(id, { courseId: 'course-M', courseCompleted: true, nextReview: day(-3), ...o });

    it('without active candidates maintenance fills the whole limit (≤ 8 topics)', () => {
      const plan = allocatePlan({
        today: TODAY,
        topics: Array.from({ length: 10 }, (_, i) => done(`M${i + 1}`, { position: i + 1 })),
      });
      expect(plan.topics).toHaveLength(8);
      expect(plan.topics.every((t) => t.list === 'maintenance')).toBe(true);
      expect(plan.topics.map((t) => t.questionCount)).toEqual([4, 4, 4, 4, 4, 4, 3, 3]);
      expect(plan.totalQuestions).toBe(30);
    });

    it('the remainder does not cross lists', () => {
      const plan = allocatePlan({
        today: TODAY,
        topics: [
          topic('A1', { nextReview: day(-1), available: ['A1-q1', 'A1-q2'] }),
          done('M1', { position: 1 }),
          done('M2', { position: 2, available: ['M2-q1'] }),
          done('M3', { position: 3 }),
        ],
      });
      expect(picked(plan)).toEqual([
        ['A1', 2],
        ['M1', 3],
        ['M2', 1],
      ]);
      expect(plan.totalQuestions).toBe(6);
    });

    it('completed course: topics without ReviewState or not yet due are not candidates', () => {
      const plan = allocatePlan({
        today: TODAY,
        topics: [done('new', { nextReview: null }), done('later', { nextReview: day(1) })],
      });
      expect(plan).toEqual({ state: 'empty', reason: 'all-done', totalQuestions: 0, topics: [] });
    });
  });
});

describe('selection rules (SRS-FUN-20)', () => {
  it('≤ 3 new topics: nearest event first, topics without an event last, then position', () => {
    const plan = allocatePlan({
      today: TODAY,
      topics: [
        topic('n1', { position: 1 }),
        topic('n2', { position: 2, eventDates: [day(20)] }),
        topic('n3', { position: 3, eventDates: [day(4), day(-1)] }),
        topic('n4', { position: 4 }),
        topic('n5', { position: 5, eventDates: [day(20)] }),
      ],
    });
    expect(plan.topics.map((t) => t.topicId)).toEqual(['n3', 'n2', 'n5']);
  });

  it('active topic: past events only and next review ahead → not a candidate', () => {
    const plan = allocatePlan({
      today: TODAY,
      topics: [topic('past', { nextReview: day(2), mastery: 0.1, eventDates: [day(-1)] })],
    });
    expect(plan).toMatchObject({ state: 'empty', reason: 'all-done' });
  });

  it('event further than 14 days does not pull an undue topic in', () => {
    const topics = [
      topic('far', { nextReview: day(2), mastery: 0, eventDates: [day(15)] }),
      topic('near', { nextReview: day(2), mastery: null, eventDates: [day(14)] }),
    ];
    expect(allocatePlan({ today: TODAY, topics }).topics.map((t) => t.topicId)).toEqual(['near']);
  });

  it('equal P: deterministic order by event, position, course creation, topic id', () => {
    const due = { nextReview: TODAY };
    const topics = [
      topic('t-b', { ...due, position: 2, courseCreatedAt: '2026-09-01T00:00:00.000Z' }),
      topic('t-a', { ...due, position: 2, courseCreatedAt: '2026-09-01T00:00:00.000Z' }),
      topic('t-old', { ...due, position: 2, courseCreatedAt: '2026-08-01T00:00:00.000Z' }),
      topic('t-first', { ...due, position: 1 }),
    ];
    const order = allocatePlan({ today: TODAY, topics }).topics.map((t) => t.topicId);
    expect(order).toEqual(['t-first', 't-old', 't-a', 't-b']);
    expect(
      allocatePlan({ today: TODAY, topics: [...topics].reverse() }).topics.map((t) => t.topicId),
    ).toEqual(order);
  });

  it('questions are taken from the head of the available list', () => {
    const plan = allocatePlan({
      today: TODAY,
      topics: [
        topic('t', {
          nextReview: TODAY,
          available: ['wrong', 'old', 'new', 'x', 'y', 'z', 'u', 'v', 'w'],
        }),
      ],
    });
    expect(plan.topics[0].questionIds).toEqual(['wrong', 'old', 'new', 'x', 'y', 'z', 'u', 'v']);
  });
});

describe('boundaries', () => {
  it('no topics or no available questions → empty no-questions', () => {
    expect(allocatePlan({ today: TODAY, topics: [] })).toEqual({
      state: 'empty',
      reason: 'no-questions',
      totalQuestions: 0,
      topics: [],
    });
    expect(allocatePlan({ today: TODAY, topics: [topic('t', { available: [] })] })).toMatchObject({
      reason: 'no-questions',
    });
  });

  it('0 candidates with available questions → empty all-done', () => {
    const plan = allocatePlan({
      today: TODAY,
      topics: [topic('t', { nextReview: day(5), mastery: 1 })],
    });
    expect(plan).toMatchObject({ state: 'empty', reason: 'all-done' });
  });

  it('40 candidates → 8 topics, 30 questions, 3…8 per topic', () => {
    const topics = Array.from({ length: 40 }, (_, i) =>
      topic(`t${String(i).padStart(2, '0')}`, { nextReview: day(-(i % 12)), position: i + 1 }),
    );
    const plan = allocatePlan({ today: TODAY, topics });
    expect(plan.topics).toHaveLength(8);
    expect(plan.totalQuestions).toBe(30);
    expect(plan.topics.every((t) => t.questionCount >= 3 && t.questionCount <= 8)).toBe(true);
    // Найпріоритетніші: 6 тем з P = 10 (прострочення 10–11) і 2 з P = 9.
    expect(plan.topics.map((t) => Math.min(t.overdueDays, 10))).toEqual([
      10, 10, 10, 10, 10, 10, 9, 9,
    ]);
  });

  it('pool smaller than the minimum: a single topic with 2 questions gets 2', () => {
    const plan = allocatePlan({
      today: TODAY,
      topics: [topic('t', { nextReview: TODAY, available: ['q1', 'q2'] })],
    });
    expect(picked(plan)).toEqual([['t', 2]]);
  });

  it('ΣP = 0 → equal distribution', () => {
    const topics = ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
      topic(id, { nextReview: TODAY, position: i + 1 }),
    );
    expect(allocatePlan({ today: TODAY, topics }).topics.map((t) => t.questionCount)).toEqual([
      6, 6, 6, 6, 6,
    ]);
  });
});
