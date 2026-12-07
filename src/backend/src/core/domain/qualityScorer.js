// QualityScorer (табл. 2.11, §2.8.1 крок 6.2): чиста функція без I/O.
import { NotImplementedError } from '../errors/index.js';

/**
 * Оцінка якості q ∈ 0…5 для теми за кількістю правильних відповідей спроби.
 * total ≥ 3 — за часткою p = correct / total (табл. А.1 srs.md); total = 2: 0 → 0, 1 → 3, 2 → 5;
 * total = 1: 0 → 0, 1 → 4 (SRS-FUN-17). Питання без відповіді вважаються неправильними.
 * @param {number} _correct 0 ≤ correct ≤ total
 * @param {number} _total ≥ 1
 * @returns {0 | 1 | 2 | 3 | 4 | 5}
 */
export function quality(_correct, _total) {
  throw new NotImplementedError('QualityScorer.quality');
}
