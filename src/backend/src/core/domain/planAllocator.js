// PlanAllocator (табл. 2.11, §2.8.2): чисті функції без I/O.
import { NotImplementedError } from '../errors/index.js';

export const PLAN_LIMITS = Object.freeze({
  limit: 30,
  qMin: 3,
  qMax: 8,
  kMax: 8,
  kMaxMaintenance: 2,
  newMax: 3,
});

/**
 * Пріоритет теми P := min(max(0, dOverdue), 10) + Ev(dEvent), де Ev(d) = 10 / max(1, d)
 * для наявного заходу і 0 — за його відсутності.
 * @param {{ dOverdue: number | null, dEvent: number | null }} _input дні прострочення
 *   повторення і дні до найближчого контрольного заходу
 * @returns {number}
 */
export function priority(_input) {
  throw new NotImplementedError('PlanAllocator.priority');
}

/**
 * Підпрограма Allocate(L, Lim): квоти питань на теми списку пропорційно P у межах
 * qMin…qMax, сума ≤ lim; рівномірний розподіл при ΣP = 0.
 * @param {number[]} _priorities P тем списку в порядку Ord
 * @param {number} _lim ліміт питань списку
 * @returns {number[]} квоти в тому самому порядку
 */
export function allocate(_priorities, _lim) {
  throw new NotImplementedError('PlanAllocator.allocate');
}

/**
 * @typedef {object} Candidate
 * @property {string} topicId
 * @property {number} p пріоритет
 * @property {'active' | 'maintenance'} list
 * @property {boolean} isNew тема без ReviewState
 */

/**
 * Відбір кандидатів (≤ newMax нових, ≤ kMax тем, ≤ kMaxMaintenance тем підтримки) і
 * квоти двох списків (§2.8.2, кроки 6–9).
 * @param {Candidate[]} _candidates упорядковані за Ord
 * @returns {{ topicId: string, quota: number }[]}
 */
export function buildPlan(_candidates) {
  throw new NotImplementedError('PlanAllocator.buildPlan');
}
