// Коефіцієнт Жаккара за триграмами слів (§2.8.3 JaccardFilter; SRS-FUN-31, SRS-FUN-78):
// чисті функції без I/O.
import { NotImplementedError } from '../errors/index.js';

/** Поріг відкидання варіанта, надто схожого на питання зразка (SRS-FUN-31). */
export const VARIANT_THRESHOLD = 0.5;
/** Поріг попередження про дублікат у черзі модерації (SRS-FUN-78). */
export const DUPLICATE_THRESHOLD = 0.8;

/**
 * J(a, b) := |Tri(a) ∩ Tri(b)| / |Tri(a) ∪ Tri(b)| для рядків з ≥ 3 слів; інакше 1 при
 * рівності нормалізованих рядків і 0 в іншому разі.
 * @param {string} _a
 * @param {string} _b
 * @returns {number} 0…1
 */
export function jaccard(_a, _b) {
  throw new NotImplementedError('jaccard');
}

/**
 * Залишає елементи, для яких max_j J(item.stem, sourceQuestions[j]) ≤ threshold.
 * @template {{ stem: string }} T
 * @param {T[]} _items
 * @param {string[]} _sourceQuestions
 * @param {number} [_threshold]
 * @returns {T[]}
 */
export function jaccardFilter(_items, _sourceQuestions, _threshold = VARIANT_THRESHOLD) {
  throw new NotImplementedError('jaccardFilter');
}
