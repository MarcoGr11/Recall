// PlanAllocator (табл. 2.11, §2.8.2 кроки 3–10, рис. 2.8): чисті функції без I/O і без
// поточного часу — дата «сьогодні» (Europe/Kyiv) передається параметром.

export const PLAN_LIMITS = Object.freeze({
  limit: 30,
  qMin: 3,
  qMax: 8,
  kMax: 8,
  kMaxMaintenance: 2,
  newMax: 3,
});

const DAY = 86_400_000;
/** a − b у днях для дат YYYY-MM-DD. @param {string} a @param {string} b */
export const daysBetween = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / DAY);

/**
 * Пріоритет теми P := min(max(0, dOverdue), 10) + Ev(dEvent), де Ev(d) = 10 / max(1, d)
 * для наявного заходу і 0 — за його відсутності (SRS-FUN-20, GAP-22).
 * @param {{ dOverdue: number, dEvent: number | null }} input дні прострочення повторення і
 *   дні до найближчого контрольного заходу
 * @returns {number}
 */
export const priority = ({ dOverdue, dEvent }) =>
  Math.min(Math.max(0, dOverdue), 10) + (dEvent === null ? 0 : 10 / Math.max(1, dEvent));

/**
 * Підпрограма Allocate(L, Lim): квоти питань на теми списку пропорційно P у межах
 * qMin…qMax, сума ≤ lim; рівномірний розподіл при ΣP = 0. Надлишок знімається з
 * найбільшої квоти, за рівності — з теми з меншим пріоритетом (останньої в порядку Ord).
 * @param {number[]} priorities P тем списку в порядку Ord
 * @param {number} lim ліміт питань списку
 * @returns {number[]} квоти в тому самому порядку
 */
export function allocate(priorities, lim) {
  const { qMin, qMax } = PLAN_LIMITS;
  const sum = priorities.reduce((s, p) => s + p, 0);
  const weights = sum === 0 ? priorities.map(() => 1) : priorities;
  const total = sum === 0 ? priorities.length : sum;
  const quota = weights.map((w) => Math.min(qMax, Math.max(qMin, Math.round((lim * w) / total))));
  let over = quota.reduce((s, q) => s + q, 0) - lim;
  while (over > 0) {
    const max = Math.max(...quota);
    quota[quota.lastIndexOf(max)] -= 1;
    over -= 1;
  }
  return quota;
}

/**
 * Тема курсу студента з даними для плану.
 * @typedef {object} PlanTopicInput
 * @property {string} topicId
 * @property {string} courseId
 * @property {string} topicTitle
 * @property {number} position
 * @property {string} courseCreatedAt ISO-час створення курсу (ключ порядку Ord)
 * @property {boolean} courseCompleted курс завершений (SRS-FUN-58)
 * @property {string | null} nextReview дата ReviewState; null — нова тема без ReviewState
 * @property {number | null} mastery засвоєння (SRS-FUN-46); null — відповідей немає
 * @property {string[]} eventDates дати контрольних заходів, що містять тему
 * @property {string[]} available доступні питання Avail(t) у порядку видачі: спершу з
 *   неправильною відповіддю, далі давно не видані, далі за id (SRS-FUN-50)
 */

/**
 * @typedef {object} PlannedTopic
 * @property {string} courseId
 * @property {string} topicId
 * @property {string} topicTitle
 * @property {'active' | 'maintenance'} list
 * @property {number} priority
 * @property {number} overdueDays
 * @property {number | null} daysToEvent
 * @property {number} questionCount
 * @property {string | null} nextReview
 * @property {string[]} questionIds
 */

/**
 * @typedef {{ state: 'ready', totalQuestions: number, topics: PlannedTopic[] }
 *   | { state: 'empty', reason: 'no-questions' | 'all-done', totalQuestions: 0, topics: [] }} PlanResult
 */

/**
 * План на день (§2.8.2 кроки 3–10): кандидати з ≥ 1 доступним питанням (GAP-19), ≤ 3 нові
 * теми (GAP-04), два списки — активні курси і підтримка завершених (R2, GAP-27) — без
 * перенесення залишку між ними, ≤ 8 тем, ≤ 30 питань, 3…8 питань на тему (GAP-21, GAP-23).
 * @param {{ today: string, topics: PlanTopicInput[] }} input
 * @returns {PlanResult}
 */
export function allocatePlan({ today, topics }) {
  const { limit, qMin, qMax, kMax, kMaxMaintenance, newMax } = PLAN_LIMITS;
  /** @typedef {PlanTopicInput & { p: number, dE: number | null, overdue: number, list: 'active' | 'maintenance' }} Cand */
  /** @type {Cand[]} */ const active = [];
  /** @type {Cand[]} */ const maintenance = [];
  /** @type {Cand[]} */ const fresh = [];
  let hasQ = false;

  for (const t of topics) {
    if (!t.available.length) continue;
    hasQ = true;
    const ahead = t.eventDates.map((d) => daysBetween(d, today)).filter((d) => d >= 0);
    const dE = ahead.length ? Math.min(...ahead) : null;
    const overdue = t.nextReview === null ? 0 : Math.max(0, daysBetween(today, t.nextReview));
    if (t.courseCompleted) {
      if (t.nextReview !== null && t.nextReview <= today)
        maintenance.push({ ...t, p: Math.min(overdue, 10), dE, overdue, list: 'maintenance' });
    } else if (t.nextReview === null) {
      fresh.push({ ...t, p: priority({ dOverdue: 0, dEvent: dE }), dE, overdue, list: 'active' });
    } else if (t.nextReview <= today || (dE !== null && dE <= 14 && (t.mastery ?? 0) < 0.8)) {
      active.push({
        ...t,
        p: priority({ dOverdue: overdue, dEvent: dE }),
        dE,
        overdue,
        list: 'active',
      });
    }
  }
  if (!hasQ) return { state: 'empty', reason: 'no-questions', totalQuestions: 0, topics: [] };

  const byEvent = (/** @type {Cand} */ a, /** @type {Cand} */ b) =>
    (a.dE ?? Infinity) - (b.dE ?? Infinity) ||
    a.position - b.position ||
    a.courseCreatedAt.localeCompare(b.courseCreatedAt) ||
    a.topicId.localeCompare(b.topicId);
  const ord = (/** @type {Cand} */ a, /** @type {Cand} */ b) => b.p - a.p || byEvent(a, b);
  active.push(...fresh.sort(byEvent).slice(0, newMax));
  active.sort(ord);
  maintenance.sort(ord);
  if (!active.length && !maintenance.length)
    return { state: 'empty', reason: 'all-done', totalQuestions: 0, topics: [] };

  const kM = active.length ? Math.min(maintenance.length, kMaxMaintenance) : 0;
  /** @type {[Cand[], number][]} */
  const lists = active.length
    ? [
        [active.slice(0, kMax - kM), limit - qMin * kM],
        [maintenance.slice(0, kM), qMin * kM],
      ]
    : [[maintenance.slice(0, kMax), limit]];

  /** @type {PlannedTopic[]} */
  const planned = [];
  for (const [list, lim] of lists) {
    if (!list.length) continue;
    const quota = allocate(
      list.map((c) => c.p),
      lim,
    );
    let carry = 0; // залишок не переходить до наступного списку (SRS-FUN-50)
    list.forEach((c, j) => {
      const take = Math.min(qMax, quota[j] + carry, c.available.length);
      carry = quota[j] + carry - take;
      planned.push({
        courseId: c.courseId,
        topicId: c.topicId,
        topicTitle: c.topicTitle,
        list: c.list,
        priority: Math.round(c.p * 100) / 100,
        overdueDays: c.overdue,
        daysToEvent: c.dE,
        questionCount: take,
        nextReview: c.nextReview,
        questionIds: c.available.slice(0, take),
      });
    });
  }
  return {
    state: 'ready',
    totalQuestions: planned.reduce((s, t) => s + t.questionCount, 0),
    topics: planned,
  };
}
