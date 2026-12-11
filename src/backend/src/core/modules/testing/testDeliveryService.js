// TestDeliveryService (табл. 2.2): старт спроби з рандомізованим порядком питань і варіантів
// (SRS-FUN-13), серверний ліміт часу (SRS-FUN-15), план на день (SRS-FUN-20, SRS-FUN-21),
// практика за темою (SRS-FUN-59).
import { DomainError } from '../../errors/index.js';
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
   * @param {import('../scheduling/index.js').DailyPlanPrioritizer} deps.dailyPlanPrioritizer
   * @param {import('../monitoring/index.js').ProgressPublisher} deps.progressPublisher
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * POST /attempts для daily_plan і practice; mock_test — MockTestService.start.
   * @param {string} userId
   * @param {{ mode: 'practice', courseId: string, topicId: string } | { mode: 'daily_plan' }} input
   */
  async start(userId, input) {
    if (input.mode === 'daily_plan') return this.#startPlan(userId);
    const { courseId, topicId } = input;
    const { courseRepository, questionReadRepository } = this.deps;
    if ((await courseRepository.access(courseId, userId))?.role !== 'student')
      throw new DomainError('forbidden');
    const [topic] = await courseRepository.findTopics(courseId, [topicId]);
    if (!topic) throw new DomainError('not-found');
    if (topic.archived_at)
      throw new DomainError('invalid-reference', {
        errors: [{ pointer: '/topicId', detail: 'Тема архівна' }],
      });

    const now = new Date();
    await this.releaseInProgress(userId, 'practice', now);
    const pool = await questionReadRepository.listForPractice({
      userId,
      courseId,
      topicId,
      today: kyivToday(now),
      limit: PRACTICE_SIZE,
    });
    if (!pool.length) throw new DomainError('insufficient-question-pool');

    return this.create(
      userId,
      'practice',
      courseId,
      now,
      pool.map((q) => ({
        id: q.id,
        positions: q.options.map((o) => o.position),
      })),
    );
  }

  /**
   * План формується повторно на момент запиту (§2.8.2); порожній або вже виконаний сьогодні
   * план → 422 plan-empty з reason (GAP-24, GAP-45). Питання — з голови Avail кожної теми
   * плану: спершу з неправильними відповідями (SRS-FUN-20).
   * @param {string} userId
   */
  async #startPlan(userId) {
    const now = new Date();
    await this.releaseInProgress(userId, 'daily_plan', now);
    const plan = await this.deps.dailyPlanPrioritizer.build(userId, now);
    if (plan.state !== 'ready')
      throw new DomainError('plan-empty', { extensions: { reason: plan.reason ?? 'all-done' } });
    const ids = plan.topics.flatMap((t) => t.questionIds);
    return this.create(
      userId,
      'daily_plan',
      null,
      now,
      ids.map((id) => ({
        id,
        positions: /** @type {number[]} */ (plan.positions.get(id)),
      })),
    );
  }

  /**
   * Перемішує питання і варіанти (SRS-FUN-13) і створює спробу з дедлайном (SRS-FUN-15);
   * mock_test — з заходом і лімітом часу зразка (SRS-FUN-35).
   * @param {string} userId @param {import('../../ports/index.js').AttemptMode} mode
   * @param {string | null} courseId @param {Date} now
   * @param {{ id: string, positions: number[] }[]} pool
   * @param {{ controlEventId: string, deadlineAt: Date }} [mock]
   */
  async create(userId, mode, courseId, now, pool, mock) {
    const questions = shuffle(pool);
    const id = await this.deps.transactionManager.run(() =>
      this.deps.attemptRepository.insert({
        userId,
        mode,
        courseId,
        controlEventId: mock?.controlEventId ?? null,
        startedAt: now,
        deadlineAt: mock?.deadlineAt ?? deadlineFor(now, questions.length),
        questions: questions.map((q) => ({ questionId: q.id, optionOrder: shuffle(q.positions) })),
      }),
    );
    // Одночасний запит уже створив спробу цього режиму (attempts_one_in_progress_uq).
    if (!id) {
      await this.releaseInProgress(userId, mode, now);
      throw new DomainError('attempt-in-progress');
    }
    this.deps.progressPublisher.emit('attempt.started', { attemptId: id }); // після COMMIT
    return this.deps.attemptService.get(userId, id);
  }

  /**
   * Чинна незавершена спроба режиму → 409 attempt-in-progress з attemptId (AF-01A);
   * прострочена — спершу завершується за §2.8.1 з причиною timer.
   * @param {string} userId @param {import('../../ports/index.js').AttemptMode} mode @param {Date} now
   */
  async releaseInProgress(userId, mode, now) {
    const open = await this.deps.attemptRepository.findInProgress(userId, mode);
    if (!open) return;
    if (open.deadline_at > now)
      throw new DomainError('attempt-in-progress', { extensions: { attemptId: open.id } });
    await this.deps.attemptService.expire(userId, open.id, now);
  }
}
