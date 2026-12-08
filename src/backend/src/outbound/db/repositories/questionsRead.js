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
    let query = this.#available(courseId, today);
    if (topicIds) query = query.where('q.topic_id', 'in', topicIds);
    return this.#withOptions(await query.orderBy('q.id').execute());
  }

  /**
   * До limit доступних питань теми: спершу з неправильною відповіддю студента (без voided),
   * далі за зростанням часу останньої видачі студенту, ще не видані — першими (SRS-FUN-59).
   * @type {IQuestionReadRepository['listForPractice']}
   */
  async listForPractice({ userId, courseId, topicId, today, limit }) {
    const mine = (/** @type {any} */ eb) =>
      eb
        .selectFrom('attempt_questions as aq')
        .innerJoin('attempts as at', 'at.id', 'aq.attempt_id')
        .whereRef('aq.question_id', '=', 'q.id')
        .where('at.user_id', '=', userId);
    const rows = await this.#available(courseId, today)
      .where('q.topic_id', '=', topicId)
      .orderBy(
        (eb) =>
          eb.exists(
            mine(eb)
              .innerJoin('answers as an', (j) =>
                j
                  .onRef('an.attempt_id', '=', 'aq.attempt_id')
                  .onRef('an.question_id', '=', 'aq.question_id'),
              )
              .where('an.is_correct', '=', false)
              .where('an.voided', '=', false)
              .select(sql.lit(1).as('one')),
          ),
        'desc',
      )
      .orderBy(
        (eb) => mine(eb).select((s) => s.fn.max('at.started_at').as('t')),
        sql`asc nulls first`,
      )
      .orderBy('q.id')
      .limit(limit)
      .execute();
    return this.#withOptions(rows);
  }

  /** @param {string} courseId @param {string} today */
  #available(courseId, today) {
    return this.tx
      .executor()
      .selectFrom('questions as q')
      .innerJoin('topics as t', 't.id', 'q.topic_id')
      .innerJoin('courses as c', 'c.id', 'q.course_id')
      .leftJoin('source_tests as s', 's.id', 'q.source_test_id')
      .leftJoin('control_events as e', 'e.id', 's.control_event_id')
      .where('q.course_id', '=', courseId)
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
