// SM2Scheduler (табл. 2.11, §2.8.1 кроки 6.5–6.8): чиста функція без I/O.

export const INITIAL_EF = 2.5;
export const MIN_EF = 1.3;
export const MAX_INTERVAL_DAYS = 365;

/**
 * @typedef {object} ReviewState
 * @property {number} ef Коефіцієнт легкості, ≥ 1,30, два знаки після коми.
 * @property {number} intervalDays 0…365
 * @property {number} repetitions ≥ 0
 * @property {string} nextReview Дата YYYY-MM-DD (Europe/Kyiv).
 * @property {number} lastQuality 0…5
 * @property {string} reviewedOn Дата останнього оновлення YYYY-MM-DD.
 */

/**
 * Один перерахунок стану SM-2 теми за спробу (SRS-FUN-19): для відсутнього стану
 * EF = 2,50, інтервал 0, повторень 0; q ≥ 3 — інтервал 1, 6, далі ⌈interval × EF⌉ (≤ 365),
 * EF := round(EF + 0,1 − (5 − q)(0,08 + (5 − q)·0,02), 2) з нижньою межею 1,30;
 * q < 3 — повторень 0, інтервал 1, EF не змінюється.
 * @param {Pick<ReviewState, 'ef' | 'intervalDays' | 'repetitions'> | null} previous
 * @param {number} q оцінка якості 0…5
 * @param {string} today дата YYYY-MM-DD (Europe/Kyiv)
 * @returns {ReviewState}
 */
export function nextReviewState(previous, q, today) {
  const { ef, intervalDays, repetitions } = previous ?? {
    ef: INITIAL_EF,
    intervalDays: 0,
    repetitions: 0,
  };
  let next;
  if (q >= 3) {
    const interval =
      repetitions === 0 ? 1 : repetitions === 1 ? 6 : Math.ceil(round2(intervalDays * ef));
    const d = 5 - q;
    next = {
      ef: Math.max(MIN_EF, round2(ef + 0.1 - d * (0.08 + d * 0.02))),
      intervalDays: Math.min(MAX_INTERVAL_DAYS, interval),
      repetitions: repetitions + 1,
    };
  } else {
    next = { ef, intervalDays: 1, repetitions: 0 };
  }
  return {
    ...next,
    nextReview: addDays(today, next.intervalDays),
    lastQuality: q,
    reviewedOn: today,
  };
}

/**
 * @param {string} date YYYY-MM-DD
 * @param {number} days
 */
export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Округлення до 2 знаків з поправкою на двійкову похибку (2,8 + 0,1 − 0,14 → 2,76). */
function round2(x) {
  return Math.round((x + Number.EPSILON) * 100) / 100;
}
