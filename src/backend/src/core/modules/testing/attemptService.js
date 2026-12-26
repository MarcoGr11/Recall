// AttemptService (табл. 2.2): фіксація відповіді (DF-02), завершення спроби транзакцією
// «результат + ReviewState» (§2.8.1, SRS-NFR-REL-01) для причин user, timer і removal.
import { quality } from '../../domain/qualityScorer.js';
import { nextReviewState } from '../../domain/sm2.js';
import { DomainError } from '../../errors/index.js';
import { kyivToday } from '../courses/index.js';
import { sameSet, toAttempt, toResult } from './rules.js';

/** @typedef {import('../../ports/index.js').AttemptRow} AttemptRow */
/** @typedef {import('../../ports/index.js').AttemptQuestionRow} AttemptQuestionRow */
/** @typedef {'user' | 'timer' | 'removal'} FinishCause */
/** @typedef {{ attempt: AttemptRow, courseIds: string[], finishedNow: boolean }} Finalized */

/** Спроб, які maintenance завершує за один запуск (SRS-FUN-15). */
export const OVERDUE_BATCH = 500;

export class AttemptService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('../../ports/index.js').IReviewStateRepository} deps.reviewStateRepository
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').ILogger} deps.logger
   * @param {import('../monitoring/index.js').ProgressPublisher} deps.progressPublisher
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** Власна спроба з питаннями, відповідями і результатом. @param {string} userId @param {string} attemptId */
  async get(userId, attemptId) {
    const a = await this.#owned(
      userId,
      await this.deps.attemptRepository.findOwned(attemptId, userId),
    );
    return toAttempt(a, await this.deps.attemptRepository.listQuestions(a.id));
  }

  /**
   * DF-02: 404 — чужа спроба, виключений учасник або питання не з цієї спроби; 409 — спробу
   * завершено; 422 — після deadlineAt або варіант не з питання. Правильність не повертається.
   * @param {string} userId @param {string} attemptId
   * @param {{ questionId: string, optionIds: string[] }} input
   */
  async submitAnswer(userId, attemptId, { questionId, optionIds }) {
    const now = new Date();
    const repo = this.deps.attemptRepository;
    const out = await this.deps.transactionManager.run(async () => {
      const a = await this.#owned(userId, await repo.lockOwned(attemptId, userId));
      const questions = await repo.listQuestions(a.id);
      const q = questions.find((x) => x.id === questionId);
      if (!q) throw new DomainError('not-found');
      if (a.status !== 'in_progress') throw new DomainError('attempt-finished');
      if (now > a.deadline_at) throw new DomainError('attempt-expired');
      const ids = q.options.map((o) => o.id);
      const foreign = optionIds.findIndex((id) => !ids.includes(id));
      if (foreign >= 0)
        throw new DomainError('option-not-in-question', {
          errors: [{ pointer: `/optionIds/${foreign}`, detail: 'Варіант не належить питанню' }],
        });
      if (q.type === 'single' && optionIds.length !== 1)
        throw new DomainError('validation-error', {
          errors: [{ pointer: '/optionIds', detail: 'Питання single приймає один варіант' }],
        });
      const correct = sameSet(
        optionIds,
        q.options.filter((o) => o.is_correct).map((o) => o.id),
      );
      // Відповідь на вилучене під час спроби питання приймається; voided — лише за voidAnswers (AF-01F).
      await repo.upsertAnswer({
        attemptId: a.id,
        questionId,
        isCorrect: correct,
        voided: q.answers_voided,
        optionIds,
        answeredAt: now,
      });
      const isCorrect = (/** @type {AttemptQuestionRow} */ x) =>
        x.id === questionId ? correct : (x.answer?.is_correct ?? false);
      const topic = questions.filter((x) => x.topic_id === q.topic_id);
      return {
        q,
        correct,
        // q теми на цей момент за §2.8.1: питання без відповіді — неправильні.
        quality: quality(topic.filter(isCorrect).length, topic.length),
        answeredCount: questions.filter((x) => x.answer || x.id === questionId).length,
        totalQuestions: questions.length,
      };
    });
    this.deps.progressPublisher.emit('attempt.answered', {
      courseId: out.q.course_id,
      studentId: userId,
      topicId: out.q.topic_id,
      attemptId,
      correct: out.correct,
      q: out.quality,
      timestamp: now.toISOString(),
    });
    return {
      questionId,
      optionIds,
      answeredAt: now.toISOString(),
      answeredCount: out.answeredCount,
      totalQuestions: out.totalQuestions,
    };
  }

  /**
   * Завершення студентом (§2.3.3, §2.8.1): повторний запит повертає збережений результат.
   * Збій транзакції (PostgreSQL недоступний, конфлікт) → 503 з Retry-After, стан не змінено.
   * @param {string} userId @param {string} attemptId
   */
  async finish(userId, attemptId) {
    let done;
    try {
      done = await this.deps.transactionManager.run(async () => {
        const a = await this.#owned(
          userId,
          await this.deps.attemptRepository.lockOwned(attemptId, userId),
        );
        const fin = await this.#finalize(a, 'user', new Date());
        return { ...fin, questions: await this.deps.attemptRepository.listQuestions(a.id) };
      });
    } catch (err) {
      if (err instanceof DomainError) throw err;
      this.deps.logger.warn({ err: /** @type {Error} */ (err).message }, 'attempt finish failed');
      throw new DomainError('service-unavailable', { retryAfter: 2 });
    }
    this.#published(done);
    return toResult(done.attempt, /** @type {any} */ (done.attempt.result), done.questions);
  }

  /**
   * Задача maintenance (SRS-FUN-15): прострочені спроби → expired з оновленням ReviewState
   * для daily_plan і mock_test; кожна спроба — окрема транзакція.
   * @param {Date} [now]
   * @returns {Promise<string[]>} ідентифікатори завершених цим запуском спроб
   */
  async expireOverdue(now = new Date()) {
    const expired = [];
    for (const { id, user_id: userId } of await this.deps.attemptRepository.listOverdue(
      now,
      OVERDUE_BATCH,
    )) {
      try {
        if (await this.expire(userId, id, now)) expired.push(id);
      } catch (err) {
        this.deps.logger.warn(
          { attemptId: id, err: /** @type {Error} */ (err).message },
          'attempt expiry failed',
        );
      }
    }
    return expired;
  }

  /**
   * Завершення простроченої спроби за таймером (§2.8.1, cause timer) в окремій транзакції.
   * @param {string} userId @param {string} attemptId @param {Date} now
   * @returns {Promise<boolean>} false — спробу вже завершено іншим запитом
   */
  async expire(userId, attemptId, now) {
    const repo = this.deps.attemptRepository;
    const done = await this.deps.transactionManager.run(async () => {
      const a = await repo.lockOwned(attemptId, userId);
      return a && this.#finalize(a, 'timer', now);
    });
    if (done) this.#published(done);
    return done?.finishedNow ?? false;
  }

  /**
   * Виключення учасника, видалення курсу або облікового запису (SRS-FUN-66, 67, 48): у транзакції
   * CourseService чи PrivacyService незавершені спроби → expired з результатом, без оновлення
   * ReviewState. @param {{ courseId?: string, userId?: string }} f
   */
  async expireForCourse(f) {
    const repo = this.deps.attemptRepository;
    const now = new Date();
    await this.deps.transactionManager.run(async () => {
      for (const { id, user_id: userId } of await repo.listInProgressForCourse(f)) {
        const a = await repo.lockOwned(id, userId);
        if (a) await this.#finalize(a, 'removal', now);
      }
    });
  }

  /** Історія спроб (SRS-FUN-60). @param {string} userId @param {{ page: number, limit: number }} page */
  async listMine(userId, page) {
    const { items, total } = await this.deps.attemptRepository.listForUser(userId, page);
    return {
      items: items.map((r) => ({
        id: r.id,
        mode: r.mode,
        status: r.status,
        courseId: r.course_id,
        controlEventId: r.control_event_id,
        startedAt: r.started_at.toISOString(),
        finishedAt: r.finished_at?.toISOString() ?? null,
        totalQuestions: r.total_questions,
        correctCount: r.correct_count,
      })),
      ...page,
      total,
    };
  }

  /**
   * §2.8.1 кроки 3–7 над заблокованою спробою в поточній транзакції.
   * @param {AttemptRow} a @param {FinishCause} cause @param {Date} now
   * @returns {Promise<Finalized>}
   */
  async #finalize(a, cause, now) {
    const questions = await this.deps.attemptRepository.listGrading(a.id);
    const courseIds = [...new Set(questions.map((q) => q.course_id))];
    if (a.status !== 'in_progress') return { attempt: a, courseIds, finishedNow: false };
    const today = kyivToday(now);
    const topicIds = [...new Set(questions.map((q) => q.topic_id))];
    if (!topicIds.length)
      throw new DomainError('internal-error', { detail: 'Спроба не містить питань' });
    const upd = (a.mode === 'daily_plan' || a.mode === 'mock_test') && cause !== 'removal';
    const states = new Map(
      // removal не змінює ReviewState: без блокування, інакше видалення курсу (спроби → стани)
      // і завершення спроби (спроба → стани) того самого студента утворюють цикл (BR-09).
      (await this.deps.reviewStateRepository.lock(a.user_id, topicIds, cause !== 'removal')).map(
        (r) => [r.topicId, r],
      ),
    );
    const topics = [];
    for (const topicId of topicIds) {
      const own = questions.filter((q) => q.topic_id === topicId);
      const correct = own.filter((q) => q.is_correct).length;
      const q = quality(correct, own.length);
      const r = states.get(topicId);
      /** @type {Omit<import('../../ports/index.js').ReviewStateRow, 'topicId'> | null} */
      let s = r ?? null;
      const updated = upd && r?.reviewedOn !== today;
      if (updated) {
        const next = nextReviewState(r ?? null, q, today);
        await this.deps.reviewStateRepository.upsert(a.user_id, topicId, next);
        s = next;
      }
      topics.push({
        topicId,
        correct,
        total: own.length,
        quality: q,
        scheduleUpdated: updated,
        ef: s?.ef ?? null,
        intervalDays: s?.intervalDays ?? null,
        repetitions: s?.repetitions ?? null,
        nextReview: s?.nextReview ?? null,
      });
    }
    const result = {
      correctCount: topics.reduce((n, t) => n + t.correct, 0),
      totalQuestions: questions.length,
      topics,
    };
    /** @type {'finished' | 'expired'} */
    const status = now <= a.deadline_at && cause === 'user' ? 'finished' : 'expired';
    await this.deps.attemptRepository.finish(a.id, { status, finishedAt: now, result });
    return {
      attempt: { ...a, status, finished_at: now, result },
      courseIds,
      finishedNow: true,
    };
  }

  /**
   * Спроба належить користувачу, і він досі учасник курсу спроби (інакше 404, SRS-FUN-54).
   * @param {string} userId @param {AttemptRow | undefined} a
   */
  async #owned(userId, a) {
    if (!a) throw new DomainError('not-found');
    if (a.course_id && !(await this.deps.courseRepository.access(a.course_id, userId))?.role)
      throw new DomainError('not-found');
    return a;
  }

  /**
   * Подія завершення після COMMIT (SRS-FUN-15); доставка в кімнати — модуль monitoring.
   * @param {Finalized} done
   */
  #published({ attempt, courseIds, finishedNow }) {
    if (!finishedNow) return;
    this.deps.progressPublisher.emit('attempt.finished', {
      attemptId: attempt.id,
      studentId: attempt.user_id,
      status: attempt.status,
      courseIds,
    });
  }
}
