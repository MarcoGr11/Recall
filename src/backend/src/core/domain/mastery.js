// Засвоєння «студент × тема» (SRS-FUN-46, §2.8.2 Mastery(t)): чиста функція без I/O.
import { NotImplementedError } from '../errors/index.js';

export const MASTERY_WINDOW = 10;

/**
 * Частка правильних серед останніх 10 відповідей теми без voided.
 * @param {boolean[]} _recentCorrect is_correct від найновішої до найстарішої
 * @returns {number | null} 0…1; null — відповідей немає
 */
export function mastery(_recentCorrect) {
  throw new NotImplementedError('mastery');
}
