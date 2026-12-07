// SM2Scheduler (табл. 2.11, §2.8.1 кроки 6.5–6.8): чиста функція без I/O.
import { NotImplementedError } from '../errors/index.js';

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
 * @param {ReviewState | null} _previous
 * @param {number} _q оцінка якості 0…5
 * @param {string} _today дата YYYY-MM-DD (Europe/Kyiv)
 * @returns {ReviewState}
 */
export function nextReviewState(_previous, _q, _today) {
  throw new NotImplementedError('SM2Scheduler.nextReviewState');
}
