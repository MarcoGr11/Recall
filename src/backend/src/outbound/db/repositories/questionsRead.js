// PgQuestionReadRepository: питання для видачі студенту (§2.3, ISP). Запит не вибирає
// question_options.is_correct — ознака правильності не залишає БД (SRS-FUN-14).
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IQuestionReadRepository} IQuestionReadRepository */

/** @implements {IQuestionReadRepository} */
export class PgQuestionReadRepository extends PgRepository {
  /**
   * approved питання неархівних тем невидаленого курсу; source_test — лише після дати заходу
   * зразка: до неї включно вони зарезервовані для пробного тесту (SRS-FUN-36, GAP-43).
   * @type {IQuestionReadRepository['listAvailable']}
   */
  async listAvailable({ courseId, topicIds, today }) {
    if (topicIds && !topicIds.length) return [];
    let query = this.#available(today).where('q.course_id', '=', courseId);
    if (topicIds) query = query.where('q.topic_id', 'in', topicIds);
    return this.#withOptions(await query.orderBy('q.id').execute());
  }

  /**
   * До limit доступних питань теми: спершу з неправильною відповіддю студента (без voided),
   * далі за зростанням часу останньої видачі студенту, ще не видані — першими (SRS-FUN-59).
   * @type {IQuestionReadRepository['listForPractice']}
   */
  async listForPractice({ userId, courseId, topicId, today, limit }) {
    const query = this.#available(today)
      .where('q.course_id', '=', courseId)
      .where('q.topic_id', '=', topicId);
    return this.#withOptions(await this.#byNeed(query, userId).limit(limit).execute());
  }

  /**
   * Доступні питання курсів, де користувач — студент, без питань спроби excludeAttemptId
   * (LastPlanAttempt, §2.8.2), у порядку SRS-FUN-59; positions — позиції варіантів.
   * @type {IQuestionReadRepository['listForPlan']}
   */
  async listForPlan({ userId, today, excludeAttemptId }) {
    let query = this.#available(today)
      .innerJoin('course_members as m', (j) =>
        j.onRef('m.course_id', '=', 'q.course_id').on('m.user_id', '=', userId),
      )
      .where('m.role', '=', 'student')
      .select((eb) =>
        eb
          .selectFrom('question_options as o')
          .whereRef('o.question_id', '=', 'q.id')
          .select(sql`array_agg(o.position ORDER BY o.position)`.as('p'))
          .as('positions'),
      );
    if (excludeAttemptId)
      query = query.where('q.id', 'not in', (eb) =>
        eb
          .selectFrom('attempt_questions')
          .select('question_id')
          .where('attempt_id', '=', excludeAttemptId),
      );
    const rows = await this.#byNeed(query, userId).execute();
    return rows.map((r) => ({
      id: r.id,
      topic_id: r.topic_id,
      positions: /** @type {number[]} */ (r.positions),
    }));
  }

  /**
   * Пул пробного тесту (SRS-FUN-36): approved питання зразка неархівних тем невидаленого курсу
   * з часом останньої видачі студенту; резерв до дати заходу тут не застосовується.
   * @type {IQuestionReadRepository['listForMockTest']}
   */
  async listForMockTest({ userId, sourceTestId }) {
    const rows = await this.tx
      .executor()
      .selectFrom('questions as q')
      .innerJoin('topics as t', 't.id', 'q.topic_id')
      .innerJoin('courses as c', 'c.id', 'q.course_id')
      .where('q.source_test_id', '=', sourceTestId)
      .where('q.status', '=', 'approved')
      .where('t.archived_at', 'is', null)
      .where('c.deleted_at', 'is', null)
      .select(['q.id', 'q.topic_id', 'q.type'])
      .select((eb) => [
        eb
          .selectFrom('question_options as o')
          .whereRef('o.question_id', '=', 'q.id')
          .select(sql`array_agg(o.position ORDER BY o.position)`.as('p'))
          .as('positions'),
        eb
          .selectFrom('attempt_questions as aq')
          .innerJoin('attempts as at', 'at.id', 'aq.attempt_id')
          .whereRef('aq.question_id', '=', 'q.id')
          .where('at.user_id', '=', userId)
          .select((s) => s.fn.max('at.started_at').as('t'))
          .as('last_issued_at'),
      ])
      .orderBy('q.id')
      .execute();
    return /** @type {any} */ (rows);
  }

  /**
   * Порядок SRS-FUN-59: спершу з неправильною відповіддю студента (без voided), далі за
   * зростанням часу останньої видачі, ще не видані — першими; далі id. Історія студента
   * збирається один раз від його спроб: з'єднання answers за (attempt_id, question_id) не
   * сканує відповіді інших користувачів (BR-24).
   * @template {import('kysely').SelectQueryBuilder<any, any, any>} Q @param {Q} query @param {string} userId
   * @returns {Q}
   */
  #byNeed(query, userId) {
    return /** @type {Q} */ (
      query
        .leftJoin(
          (/** @type {any} */ eb) =>
            eb
              .selectFrom('attempts as at')
              .innerJoin('attempt_questions as aq', 'aq.attempt_id', 'at.id')
              .leftJoin('answers as an', (/** @type {any} */ j) =>
                j
                  .onRef('an.attempt_id', '=', 'aq.attempt_id')
                  .onRef('an.question_id', '=', 'aq.question_id'),
              )
              .where('at.user_id', '=', userId)
              .groupBy('aq.question_id')
              .select([
                'aq.question_id',
                sql`max(at.started_at)`.as('issued_at'),
                sql`bool_or(NOT an.is_correct AND NOT an.voided)`.as('wrong'),
              ])
              .as('mine'),
          (/** @type {any} */ j) => j.onRef('mine.question_id', '=', 'q.id'),
        )
        .orderBy(sql`coalesce(mine.wrong, false)`, 'desc')
        .orderBy('mine.issued_at', (/** @type {any} */ ob) => ob.asc().nullsFirst())
        .orderBy('q.id')
    );
  }

  /** @param {string} today */
  #available(today) {
    return this.tx
      .executor()
      .selectFrom('questions as q')
      .innerJoin('topics as t', 't.id', 'q.topic_id')
      .innerJoin('courses as c', 'c.id', 'q.course_id')
      .leftJoin('source_tests as s', 's.id', 'q.source_test_id')
      .leftJoin('control_events as e', 'e.id', 's.control_event_id')
      .where('q.status', '=', 'approved')
      .where('t.archived_at', 'is', null)
      .where('c.deleted_at', 'is', null)
      .where((eb) => eb.or([eb('q.source', '<>', 'source_test'), eb('e.event_date', '<', today)]))
      .select(['q.id', 'q.topic_id', 'q.type', 'q.stem']);
  }

  /** @param {{ id: string, topic_id: string, type: any, stem: string }[]} questions */
  async #withOptions(questions) {
    if (!questions.length) return [];
    const options = await this.tx
      .executor()
      .selectFrom('question_options')
      .select(['question_id', 'id', 'text', 'position'])
      .where(
        'question_id',
        'in',
        questions.map((q) => q.id),
      )
      .orderBy('position')
      .execute();
    return questions.map((q) => ({
      ...q,
      options: options
        .filter((o) => o.question_id === q.id)
        .map(({ id, text, position }) => ({ id, text, position })),
    }));
  }
}
