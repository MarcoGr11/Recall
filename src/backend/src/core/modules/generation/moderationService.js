// ModerationService (табл. 2.11): ручне створення питання (SRS-FUN-56), перелік питань курсу,
// редагування чернетки і текстових полів схваленого питання (SRS-FUN-28, SRS-FUN-63), вилучення
// з voidAnswers і заміна через replacesQuestionId (SRS-FUN-63), попередження про дублікати
// (SRS-FUN-78); схвалення, масове схвалення і відхилення чернеток (SRS-FUN-28, SRS-FUN-72); зміна і
// запис у журнал дій — в одній транзакції (SRS-FUN-12). Імпорт — наступні зрізи.
import { findDuplicate } from '../../domain/jaccard.js';
import { DomainError } from '../../errors/index.js';
import { isTextOnlyChange, optionsError, optionTextErrors, toQuestion } from './rules.js';

/** @typedef {import('../../ports/index.js').PageRequest} PageRequest */
/** @typedef {import('../../ports/index.js').QuestionType} QuestionType */
/** @typedef {{ text: string, isCorrect: boolean }} OptionInput */

export class ModerationService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IQuestionWriteRepository} deps.questionWriteRepository
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../courses/index.js').ContentAuditLog} deps.contentAuditLog
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * За замовчуванням — чернетки (контракт listQuestions). Для чернеток — попередження про
   * дублікати з іншими чернетками і схваленими питаннями теми (SRS-FUN-78, §2.8.3).
   * @param {string} courseId
   * @param {{ status: import('../../ports/index.js').QuestionStatus, topicId?: string,
   *   generationJobId?: string }} filter
   * @param {PageRequest} page
   */
  async listQuestions(courseId, filter, page) {
    const repo = this.deps.questionWriteRepository;
    const r = await repo.list(courseId, filter, page);
    const stems = new Map();
    if (filter.status === 'draft')
      for (const topicId of new Set(r.items.map((q) => q.topic_id)))
        stems.set(topicId, await repo.listStems(courseId, topicId));
    return {
      items: r.items.map((q) =>
        filter.status === 'draft'
          ? toQuestion(
              q,
              findDuplicate(
                q.stem,
                stems.get(q.topic_id).filter((/** @type {{ id: string }} */ s) => s.id !== q.id),
              ),
            )
          : toQuestion(q),
      ),
      page: page.page,
      limit: page.limit,
      total: r.total,
    };
  }

  /**
   * Чернетка → approved з approved_by і approved_at (SRS-FUN-28); не чернетка → 409
   * question-not-draft, інша версія → 409 version-conflict.
   * @param {string} userId @param {string} courseId @param {string} questionId
   * @param {{ version: number }} input
   */
  async approveQuestion(userId, courseId, questionId, { version }) {
    return this.deps.transactionManager.run(async () => {
      await this.#draft(courseId, questionId, version);
      await this.deps.questionWriteRepository.approve([questionId], userId);
      await this.#audit(userId, 'approve', questionId, { courseId });
      return toQuestion(await this.#find(courseId, questionId));
    });
  }

  /**
   * Чернетка → rejected з причиною (SRS-FUN-28).
   * @param {string} userId @param {string} courseId @param {string} questionId
   * @param {{ version: number, reason: string }} input
   */
  async rejectQuestion(userId, courseId, questionId, { version, reason }) {
    return this.deps.transactionManager.run(async () => {
      await this.#draft(courseId, questionId, version);
      await this.deps.questionWriteRepository.reject(questionId, reason);
      await this.#audit(userId, 'reject', questionId, { courseId });
      return toQuestion(await this.#find(courseId, questionId));
    });
  }

  /**
   * До 100 чернеток атомарно (SRS-FUN-72): питання не з курсу → 404; хоча б одна з іншою
   * версією або не draft → 409 version-conflict з errors[].pointer /items/{індекс}.
   * @param {string} userId @param {string} courseId
   * @param {{ questionId: string, version: number }[]} items
   */
  async approveQuestions(userId, courseId, items) {
    const repo = this.deps.questionWriteRepository;
    const ids = items.map((i) => i.questionId);
    return this.deps.transactionManager.run(async () => {
      const rows = new Map((await repo.lockMany(courseId, ids)).map((q) => [q.id, q]));
      if (rows.size !== new Set(ids).size) throw new DomainError('not-found');
      const errors = items.flatMap(({ questionId, version }, i) => {
        const q = /** @type {{ status: string, version: number }} */ (rows.get(questionId));
        if (q.status !== 'draft')
          return [{ pointer: `/items/${i}`, detail: 'Питання не є чернеткою' }];
        if (q.version !== version)
          return [{ pointer: `/items/${i}`, detail: 'Версія не збігається' }];
        return [];
      });
      if (errors.length) throw new DomainError('version-conflict', { errors });
      await repo.approve(ids, userId);
      for (const id of ids) await this.#audit(userId, 'approve', id, { courseId, bulk: true });
      return { approved: ids.length };
    });
  }

  /**
   * Одразу approved, source manual, created_by і approved_by — автор (SRS-FUN-56). Тема іншого
   * курсу або архівна, replacesQuestionId не вилученого питання курсу → 422 invalid-reference.
   * @param {string} userId @param {string} courseId
   * @param {{ topicId: string, type: QuestionType, stem: string, explanation?: string | null,
   *   options: OptionInput[], replacesQuestionId?: string }} input
   */
  async createQuestion(userId, courseId, input) {
    const repo = this.deps.questionWriteRepository;
    return this.deps.transactionManager.run(async () => {
      if (!(await this.deps.courseRepository.lock(courseId))) throw new DomainError('not-found');
      await this.#assertTopic(courseId, input.topicId);
      const replaces = input.replacesQuestionId ?? null;
      if (replaces && (await repo.findForUpdate(courseId, replaces))?.status !== 'retired')
        throw invalidReference('/replacesQuestionId', 'Замінити можна лише вилучене питання курсу');
      const duplicateOfId = findDuplicate(
        input.stem,
        await repo.listStems(courseId, input.topicId),
      );
      const id = await repo.insertManual({
        courseId,
        topicId: input.topicId,
        type: input.type,
        stem: input.stem,
        explanation: input.explanation ?? null,
        options: input.options,
        authorId: userId,
        replacesQuestionId: replaces,
      });
      await this.#audit(userId, 'create', id, { courseId, replacesQuestionId: replaces });
      return toQuestion(await this.#find(courseId, id), duplicateOfId);
    });
  }

  /**
   * Версія не збігається → 409; rejected або retired → 422 question-not-editable. Схвалене —
   * лише текстові поля без перестановки варіантів і суттєвої зміни їх текстів (BR-07), інша
   * зміна → 422; чернетка — будь-які поля з тією самою валідацією.
   * Кожне редагування збільшує version на 1.
   * @param {string} userId @param {string} courseId @param {string} questionId
   * @param {{ version: number, topicId?: string, type?: QuestionType, stem?: string,
   *   explanation?: string | null, options?: OptionInput[] }} input
   */
  async updateQuestion(userId, courseId, questionId, { version, ...patch }) {
    const repo = this.deps.questionWriteRepository;
    return this.deps.transactionManager.run(async () => {
      const q = await this.#editable(courseId, questionId, version);
      if (q.status === 'approved') {
        if (!isTextOnlyChange(q, patch)) throw new DomainError('question-not-editable');
        const errors = patch.options ? optionTextErrors(q.options, patch.options) : [];
        if (errors.length) throw new DomainError('question-not-editable', { errors });
        await repo.update(questionId, { stem: patch.stem, explanation: patch.explanation });
        if (patch.options)
          await repo.updateOptionTexts(
            questionId,
            patch.options.map((o) => o.text),
          );
      } else {
        if (patch.topicId && patch.topicId !== q.topic_id)
          await this.#assertTopic(courseId, patch.topicId);
        const type = patch.type ?? q.type;
        const error = optionsError(
          type,
          patch.options ?? q.options.map((o) => ({ isCorrect: o.is_correct })),
        );
        if (error)
          throw new DomainError('validation-error', {
            errors: [{ pointer: '/options', detail: error }],
          });
        await repo.update(questionId, patch);
      }
      await this.#audit(userId, 'update', questionId, { courseId, status: q.status });
      return toQuestion(await this.#find(courseId, questionId));
    });
  }

  /**
   * Лише approved, інакше 422; voidAnswers → відповіді voided (не враховуються в
   * засвоєнні), ReviewState не перераховується (SRS-FUN-63).
   * @param {string} userId @param {string} courseId @param {string} questionId
   * @param {{ version: number, voidAnswers?: boolean }} input
   */
  async retireQuestion(userId, courseId, questionId, { version, voidAnswers = false }) {
    const repo = this.deps.questionWriteRepository;
    await this.deps.transactionManager.run(async () => {
      const q = await this.#editable(courseId, questionId, version);
      if (q.status !== 'approved') throw new DomainError('question-not-editable');
      await repo.retire(questionId, voidAnswers);
      const voidedAnswers = voidAnswers ? await repo.voidAnswers(questionId) : 0;
      await this.#audit(userId, 'retire', questionId, { courseId, voidAnswers, voidedAnswers });
    });
  }

  // ---------- внутрішні кроки ----------

  /**
   * Питання курсу під блокуванням: немає → 404, інша версія → 409, rejected/retired → 422.
   * @param {string} courseId @param {string} questionId @param {number} version
   */
  async #editable(courseId, questionId, version) {
    const q = await this.#find(courseId, questionId);
    if (q.version !== version) throw new DomainError('version-conflict');
    if (q.status === 'rejected' || q.status === 'retired')
      throw new DomainError('question-not-editable');
    return q;
  }

  /**
   * Чернетка курсу під блокуванням: немає → 404, не draft → 409 question-not-draft,
   * інша версія → 409 version-conflict.
   * @param {string} courseId @param {string} questionId @param {number} version
   */
  async #draft(courseId, questionId, version) {
    const q = await this.#find(courseId, questionId);
    if (q.status !== 'draft') throw new DomainError('question-not-draft');
    if (q.version !== version) throw new DomainError('version-conflict');
    return q;
  }

  /** @param {string} courseId @param {string} questionId */
  async #find(courseId, questionId) {
    const q = await this.deps.questionWriteRepository.findForUpdate(courseId, questionId);
    if (!q) throw new DomainError('not-found');
    return q;
  }

  /** Тема курсу, не архівна (SRS-FUN-56). @param {string} courseId @param {string} topicId */
  async #assertTopic(courseId, topicId) {
    const [topic] = await this.deps.courseRepository.findTopics(courseId, [topicId]);
    if (!topic || topic.archived_at !== null)
      throw invalidReference('/topicId', 'Тема не належить курсу або архівна');
  }

  /**
   * @param {string} actorId
   * @param {'create' | 'update' | 'retire' | 'approve' | 'reject'} action
   * @param {string} questionId @param {Record<string, unknown>} meta
   */
  #audit(actorId, action, questionId, meta) {
    return this.deps.contentAuditLog.record({
      actorId,
      action,
      entity: 'question',
      entityId: questionId,
      meta,
    });
  }
}

/** @param {string} pointer @param {string} detail */
const invalidReference = (pointer, detail) =>
  new DomainError('invalid-reference', { errors: [{ pointer, detail }] });
