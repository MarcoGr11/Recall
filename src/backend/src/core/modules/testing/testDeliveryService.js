// TestDeliveryService (табл. 2.2): старт спроби з рандомізованим порядком питань і варіантів
// (SRS-FUN-13), серверний ліміт часу (SRS-FUN-15), практика за темою (SRS-FUN-59).
import { DomainError, NotImplementedError } from '../../errors/index.js';
import { kyivToday } from '../courses/index.js';
import { deadlineFor, shuffle } from './rules.js';

/** Питань у спробі practice (SRS-FUN-59). */
export const PRACTICE_SIZE = 10;

export class TestDeliveryService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').IQuestionReadRepository} deps.questionReadRepository
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('./attemptService.js').AttemptService} deps.attemptService
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * POST /attempts. daily_plan і mock_test — зрізи 5 і 8 (501).
   * @param {string} userId
   * @param {{ mode: 'practice', courseId: string, topicId: string }
   *   | { mode: 'daily_plan' } | { mode: 'mock_test', courseId: string, controlEventId: string }} input
   */
  async start(userId, input) {
    if (input.mode !== 'practice') throw new NotImplementedError(`startAttempt (${input.mode})`);
    const { courseId, topicId } = input;
    const { courseRepository, questionReadRepository, attemptRepository } = this.deps;
    if ((await courseRepository.access(courseId, userId))?.role !== 'student')
      throw new DomainError('forbidden');
    const [topic] = await courseRepository.findTopics(courseId, [topicId]);
    if (!topic) throw new DomainError('not-found');
    if (topic.archived_at)
      throw new DomainError('invalid-reference', {
        errors: [{ pointer: '/topicId', detail: 'Тема архівна' }],
      });

    const now = new Date();
    await this.#releaseInProgress(userId, 'practice', now);
    const pool = await questionReadRepository.listForPractice({
      userId,
      courseId,
      topicId,
      today: kyivToday(now),
      limit: PRACTICE_SIZE,
    });
    if (!pool.length) throw new DomainError('insufficient-question-pool');

    const questions = shuffle(pool);
    const id = await this.deps.transactionManager.run(() =>
      attemptRepository.insert({
        userId,
        mode: 'practice',
        courseId,
        controlEventId: null,
        startedAt: now,
        deadlineAt: deadlineFor(now, questions.length),
        questions: questions.map((q) => ({
          questionId: q.id,
          optionOrder: shuffle(q.options.map((o) => o.position)),
        })),
      }),
    );
    // Одночасний запит уже створив спробу цього режиму (attempts_one_in_progress_uq).
    if (!id) {
      await this.#releaseInProgress(userId, 'practice', now);
      throw new DomainError('attempt-in-progress');
    }
    return this.deps.attemptService.get(userId, id);
  }

  /**
   * Чинна незавершена спроба режиму → 409 attempt-in-progress з attemptId (AF-01A);
   * прострочена — спершу завершується за §2.8.1 з причиною timer.
   * @param {string} userId @param {'practice'} mode @param {Date} now
   */
  async #releaseInProgress(userId, mode, now) {
    const open = await this.deps.attemptRepository.findInProgress(userId, mode);
    if (!open) return;
    if (open.deadline_at > now)
      throw new DomainError('attempt-in-progress', { extensions: { attemptId: open.id } });
    await this.deps.attemptService.expire(userId, open.id, now);
  }
}
