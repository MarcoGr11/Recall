// QualityScorer (табл. 2.11, §2.8.1 крок 6.2): чиста функція без I/O.

/**
 * Оцінка якості q ∈ 0…5 для теми за кількістю правильних відповідей спроби.
 * total ≥ 3 — за часткою p = correct / total (табл. А.1 srs.md); total = 2: 0 → 0, 1 → 3, 2 → 5;
 * total = 1: 0 → 0, 1 → 4 (SRS-FUN-17). Питання без відповіді вважаються неправильними.
 * Межі порівнюються в цілих числах, щоб уникнути похибки ділення (9 / 10 = 0,9 → 5).
 * @param {number} correct 0 ≤ correct ≤ total
 * @param {number} total ≥ 1
 * @returns {0 | 1 | 2 | 3 | 4 | 5}
 */
export function quality(correct, total) {
  if (correct <= 0) return 0;
  if (total === 1) return 4;
  if (total === 2) return correct === 1 ? 3 : 5;
  if (correct * 10 >= total * 9) return 5;
  if (correct * 4 >= total * 3) return 4;
  if (correct * 5 >= total * 3) return 3;
  if (correct * 5 >= total * 2) return 2;
  return 1;
}
