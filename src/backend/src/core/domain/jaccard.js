// Коефіцієнт Жаккара за триграмами слів (§2.8.3 JaccardFilter; SRS-FUN-31, SRS-FUN-32,
// SRS-FUN-78): чисті функції без I/O.

/** Поріг відкидання варіанта, надто схожого на питання зразка (SRS-FUN-31). */
export const VARIANT_THRESHOLD = 0.5;
/** Поріг попередження про дублікат у черзі модерації (SRS-FUN-78). */
export const DUPLICATE_THRESHOLD = 0.8;

/** Нормалізація: нижній регістр, без розділових знаків; слова. @param {string} s */
const words = (s) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** @param {string[]} w */
const trigrams = (w) => new Set(w.slice(2).map((_, i) => w.slice(i, i + 3).join(' ')));

/**
 * J(a, b) := |Tri(a) ∩ Tri(b)| / |Tri(a) ∪ Tri(b)| для рядків з ≥ 3 слів; інакше 1 при
 * рівності нормалізованих рядків і 0 в іншому разі.
 * @param {string} a
 * @param {string} b
 * @returns {number} 0…1
 */
export function jaccard(a, b) {
  const [wa, wb] = [words(a), words(b)];
  if (wa.length < 3 || wb.length < 3) return wa.join(' ') === wb.join(' ') ? 1 : 0;
  const [ta, tb] = [trigrams(wa), trigrams(wb)];
  const common = [...ta].filter((t) => tb.has(t)).length;
  return common / (ta.size + tb.size - common);
}

/**
 * Залишає елементи, для яких max_j J(item.stem, sourceQuestions[j]) ≤ threshold.
 * @template {{ stem: string }} T
 * @param {T[]} items
 * @param {string[]} sourceQuestions
 * @param {number} [threshold]
 * @returns {T[]}
 */
export const jaccardFilter = (items, sourceQuestions, threshold = VARIANT_THRESHOLD) =>
  items.filter((it) => sourceQuestions.every((s) => jaccard(it.stem, s) <= threshold));

/**
 * Перше найсхожіше питання з J ≥ 0,8 або null (SRS-FUN-78).
 * @param {string} stem @param {{ id: string, stem: string }[]} existing
 */
export function findDuplicate(stem, existing) {
  let best = { id: /** @type {string | null} */ (null), j: DUPLICATE_THRESHOLD };
  for (const q of existing) {
    const j = jaccard(stem, q.stem);
    if (j >= best.j && (best.id === null || j > best.j)) best = { id: q.id, j };
  }
  return best.id;
}
