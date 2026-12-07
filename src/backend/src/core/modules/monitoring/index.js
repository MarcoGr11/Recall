// Модуль monitoring (табл. 2.2): MasteryService, AntiCheatEventService, ProgressPublisher.
import { EventEmitter } from 'node:events';

/**
 * Шина доменних подій у межах процесу (Observer, §2.1.2): emit — лише після COMMIT,
 * доставка best-effort.
 */
export class ProgressPublisher extends EventEmitter {}

/** Засвоєння «студент × тема», підтвердження і відкликання (SRS-FUN-46, 47, 60, 68). */
export class MasteryService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   */
  constructor(deps) {
    this.deps = deps;
  }
}

/** Події антисписування і агрегати exit_count, away_ms (SRS-FUN-37…39, 41). */
export class AntiCheatEventService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IAntiCheatEventRepository} deps.antiCheatEventRepository
   * @param {ProgressPublisher} deps.progressPublisher
   */
  constructor(deps) {
    this.deps = deps;
  }
}
