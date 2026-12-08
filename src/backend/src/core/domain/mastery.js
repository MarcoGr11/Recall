// Засвоєння «студент × тема» (SRS-FUN-46, §2.8.2 Mastery(t)): чиста функція без I/O.

export const MASTERY_WINDOW = 10;

/**
 * Частка правильних серед останніх 10 відповідей теми без voided.
 * @param {boolean[]} recentCorrect is_correct від найновішої до найстарішої
 * @returns {number | null} 0…1; null — відповідей немає
 */
export function mastery(recentCorrect) {
  const window = recentCorrect.slice(0, MASTERY_WINDOW);
  if (window.length === 0) return null;
  return window.filter(Boolean).length / window.length;
}
