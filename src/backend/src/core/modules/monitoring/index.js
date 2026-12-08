// Модуль monitoring (табл. 2.2): MasteryService, AntiCheatEventService, ProgressPublisher.
import { EventEmitter } from 'node:events';
import { mastery } from '../../domain/mastery.js';
import { DomainError } from '../../errors/index.js';
import { isCourseCompleted, kyivToday } from '../courses/index.js';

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

  /** Прогрес студента для дерева знань (SRS-FUN-60, SRS-FUN-61). @param {string} userId */
  async listMyTopics(userId) {
    const today = kyivToday(new Date());
    const rows = await this.deps.attemptRepository.listStudentTopics(userId);
    return {
      items: rows.map((r) => ({
        courseId: r.course_id,
        courseTitle: r.course_title,
        courseCompleted: isCourseCompleted(
          { eventCount: r.event_count, lastEventDate: r.last_event_date },
          today,
        ),
        topicId: r.topic_id,
        topicTitle: r.topic_title,
        position: r.position,
        mastery: mastery(r.recent),
        answered: r.answered,
        nextReview: r.next_review,
        confirmedAt: r.confirmed_at?.toISOString() ?? null,
      })),
    };
  }
}

/** Події антисписування і агрегати exit_count, away_ms (SRS-FUN-37…39, 41). */
export class AntiCheatEventService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('../../ports/index.js').IAntiCheatEventRepository} deps.antiCheatEventRepository
   * @param {ProgressPublisher} deps.progressPublisher
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * mock_test — окремі події з дедуплікацією за clientEventId; daily_plan і practice — лише
   * накопичувальні totals (GAP-40). Поле, що не відповідає режиму, → 400; завершена спроба → 409.
   * @param {string} userId @param {string} attemptId
   * @param {{ events?: { clientEventId: string, type: string, occurredAt: string,
   *   durationMs?: number | null }[], totals?: { exitCount: number, awayMs: number } }} batch
   */
  async record(userId, attemptId, { events, totals }) {
    const result = await this.deps.transactionManager.run(async () => {
      const a = await this.deps.attemptRepository.lockOwned(attemptId, userId);
      if (!a) throw new DomainError('not-found');
      const mock = a.mode === 'mock_test';
      const wrong = mock ? totals && '/totals' : events && '/events';
      if (wrong)
        throw new DomainError('validation-error', {
          errors: [
            {
              pointer: wrong,
              detail: mock
                ? 'Для mock_test передаються окремі події'
                : 'Для daily_plan і practice передаються лише totals',
            },
          ],
        });
      if (a.status !== 'in_progress') throw new DomainError('attempt-finished');
      if (!mock) {
        await this.deps.antiCheatEventRepository.raiseTotals(a.id, /** @type {any} */ (totals));
        return { accepted: 0, duplicates: 0 };
      }
      const list = /** @type {NonNullable<typeof events>} */ (events);
      const accepted = await this.deps.antiCheatEventRepository.insertEvents(a.id, list);
      return { accepted, duplicates: list.length - accepted };
    });
    this.deps.progressPublisher.emit('attempt.events', { attemptId, studentId: userId });
    return result;
  }
}
