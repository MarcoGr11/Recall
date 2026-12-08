// PgQuestionReadRepository: питання для видачі студенту (§2.3, ISP). Запит не вибирає
// question_options.is_correct — ознака правильності не залишає БД (SRS-FUN-14).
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
    const db = this.tx.executor();
    let query = db
      .selectFrom('questions as q')
      .innerJoin('topics as t', 't.id', 'q.topic_id')
      .innerJoin('courses as c', 'c.id', 'q.course_id')
      .leftJoin('source_tests as s', 's.id', 'q.source_test_id')
      .leftJoin('control_events as e', 'e.id', 's.control_event_id')
      .where('q.course_id', '=', courseId)
      .where('q.status', '=', 'approved')
      .where('t.archived_at', 'is', null)
      .where('c.deleted_at', 'is', null)
      .where((eb) => eb.or([eb('q.source', '<>', 'source_test'), eb('e.event_date', '<', today)]));
    if (topicIds) {
      if (!topicIds.length) return [];
      query = query.where('q.topic_id', 'in', topicIds);
    }
    const questions = await query
      .select(['q.id', 'q.topic_id', 'q.type', 'q.stem'])
      .orderBy('q.id')
      .execute();
    if (!questions.length) return [];
    const options = await db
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
