// MockTestService (табл. 2.11): публікація пробного тесту за зразком заходу (SRS-FUN-35), старт
// спроби mock_test з вибором питань (SRS-FUN-36), результати групи (SRS-FUN-70), видалення без
// спроб (SRS-FUN-64).
import { DomainError } from '../../errors/index.js';
import { kyivToday } from '../courses/index.js';
import { pickMockQuestions } from './rules.js';

/** @typedef {import('../../ports/index.js').PageRequest} PageRequest */
/** @typedef {import('../../ports/index.js').MockTestRow} MockTestRow */

/** @param {MockTestRow} m */
const toMockTest = (m) => ({
  id: m.id,
  controlEventId: m.control_event_id,
  controlEventType: m.event_type,
  controlEventTitle: m.event_title,
  eventDate: m.event_date,
  timeLimitMinutes: m.time_limit_minutes,
  questionCount: m.question_count,
  publishedAt: m.published_at.toISOString(),
});

/** @param {{ items: unknown[], total: number }} r @param {PageRequest} p */
const toPage = (r, p) => ({ items: r.items, page: p.page, limit: p.limit, total: r.total });

export class MockTestService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').IMockTestRepository} deps.mockTestRepository
   * @param {import('../../ports/index.js').IQuestionReadRepository} deps.questionReadRepository
   * @param {import('../courses/contentAuditLog.js').ContentAuditLog} deps.contentAuditLog
   * @param {import('./testDeliveryService.js').TestDeliveryService} deps.testDeliveryService
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** SRS-FUN-35. @param {string} courseId @param {PageRequest} page */
  async list(courseId, page) {
    const r = await this.deps.mockTestRepository.list(courseId, page);
    return toPage({ ...r, items: r.items.map(toMockTest) }, page);
  }

  /**
   * Зразок заходу з пулом approved питань ≥ 2 × структура за кожною комбінацією (SRS-FUN-35).
   * Перша публікація → created, повторна — заміна зразка; розпочаті спроби зберігають питання.
   * @param {string} userId @param {string} courseId @param {string} eventId
   * @param {{ sourceTestId: string }} input
   */
  async publish(userId, courseId, eventId, { sourceTestId }) {
    const { courseRepository: courses, mockTestRepository: repo } = this.deps;
    return this.deps.transactionManager.run(async () => {
      if (!(await courses.findControlEvent(courseId, eventId))) throw new DomainError('not-found');
      const st = await courses.findSourceTest(courseId, sourceTestId);
      // Зразок іншого заходу або курсу → 404 (контракт publishMockTest).
      if (!st || st.control_event_id !== eventId) throw new DomainError('not-found');
      const pool = await repo.approvedPool(st.id);
      const short = st.structure.find(
        (x) =>
          (pool.find((p) => p.topic_id === x.topic_id && p.type === x.question_type)?.n ?? 0) <
          2 * x.question_count,
      );
      if (short) {
        const n = pool.find(
          (p) => p.topic_id === short.topic_id && p.type === short.question_type,
        )?.n;
        throw new DomainError('insufficient-question-pool', {
          detail: `Для теми «${short.title}» і типу ${short.question_type} потрібно ${
            2 * short.question_count
          } схвалених питань, наявно ${n ?? 0}.`,
        });
      }
      const created = await repo.upsert({
        controlEventId: eventId,
        sourceTestId,
        publishedBy: userId,
      });
      const m = /** @type {MockTestRow} */ (await repo.findByEvent(courseId, eventId));
      await this.deps.contentAuditLog.record({
        actorId: userId,
        action: 'publish',
        entity: 'mock_test',
        entityId: m.id,
        meta: { courseId, controlEventId: eventId, sourceTestId },
      });
      return { created, mockTest: toMockTest(m) };
    });
  }

  /**
   * Лише без спроб, інакше 409 has-dependencies (SRS-FUN-64).
   * @param {string} userId @param {string} courseId @param {string} eventId
   */
  async delete(userId, courseId, eventId) {
    const repo = this.deps.mockTestRepository;
    await this.deps.transactionManager.run(async () => {
      const m = await repo.findByEvent(courseId, eventId);
      if (!m) throw new DomainError('not-found');
      if (await repo.hasAttempts(eventId)) throw new DomainError('has-dependencies');
      await repo.delete(eventId);
      await this.deps.contentAuditLog.record({
        actorId: userId,
        action: 'delete',
        entity: 'mock_test',
        entityId: m.id,
        meta: { courseId, controlEventId: eventId },
      });
    });
  }

  /**
   * Спроба mock_test (SRS-FUN-36): після дати заходу → 422 mock-test-closed (дата включно —
   * ще можна, межа резерву GAP-43); дедлайн — ліміт часу зразка (SRS-FUN-35).
   * @param {string} userId @param {{ courseId: string, controlEventId: string }} input
   */
  async start(userId, { courseId, controlEventId }) {
    const { courseRepository: courses } = this.deps;
    if ((await courses.access(courseId, userId))?.role !== 'student')
      throw new DomainError('forbidden');
    const m = await this.deps.mockTestRepository.findByEvent(courseId, controlEventId);
    if (!m) throw new DomainError('not-found');
    const now = new Date();
    if (m.event_date < kyivToday(now)) throw new DomainError('mock-test-closed');

    await this.deps.testDeliveryService.releaseInProgress(userId, 'mock_test', now);
    const st = /** @type {import('../../ports/index.js').SourceTestRow} */ (
      await courses.findSourceTest(courseId, m.source_test_id)
    );
    const picked = pickMockQuestions(
      await this.deps.questionReadRepository.listForMockTest({ userId, sourceTestId: st.id }),
      st.structure.map((x) => ({
        topicId: x.topic_id,
        questionType: x.question_type,
        questionCount: x.question_count,
      })),
    );
    if (!picked) throw new DomainError('insufficient-question-pool');
    return this.deps.testDeliveryService.create(
      userId,
      'mock_test',
      courseId,
      now,
      picked.map((q) => ({ id: q.id, positions: q.positions })),
      { controlEventId, deadlineAt: new Date(now.getTime() + st.time_limit_minutes * 60_000) },
    );
  }

  /**
   * Результати групи (SRS-FUN-70, GAP-39): частка — правильні / питання спроби; спроби finished
   * і expired; без спроб — attempts 0 і null.
   * @param {string} courseId @param {string} eventId @param {PageRequest} page
   */
  async results(courseId, eventId, page) {
    if (!(await this.deps.courseRepository.findControlEvent(courseId, eventId)))
      throw new DomainError('not-found');
    const r = await this.deps.mockTestRepository.results(courseId, eventId, page);
    return toPage(
      {
        total: r.total,
        items: r.items.map((x) => ({
          userId: x.user_id,
          displayName: x.display_name,
          email: x.email,
          attempts: x.attempts,
          bestScore: x.best_score,
          lastScore: x.last_score,
          lastExitCount: x.last_exit_count,
          topics: (x.last_topics ?? []).map((t) => ({
            topicId: t.topicId,
            score: t.correct / t.total,
          })),
        })),
      },
      page,
    );
  }
}
