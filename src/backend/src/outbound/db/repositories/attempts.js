// PgAttemptRepository: attempts, attempt_questions (§2.7).
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IAttemptRepository} IAttemptRepository */

/** @implements {IAttemptRepository} */
export class PgAttemptRepository extends PgRepository {
  /**
   * Незавершені спроби курсу (practice, mock_test) і спроби плану на день з питаннями курсу
   * → expired; ReviewState не змінюється (SRS-FUN-66, SRS-FUN-67).
   * @type {IAttemptRepository['expireInProgressForCourse']}
   */
  async expireInProgressForCourse({ courseId, userId }) {
    let query = this.tx
      .executor()
      .updateTable('attempts')
      .set({ status: 'expired', finished_at: new Date() })
      .where('status', '=', 'in_progress')
      .where((eb) =>
        eb.or([
          eb('course_id', '=', courseId),
          eb.exists(
            eb
              .selectFrom('attempt_questions as aq')
              .innerJoin('questions as q', 'q.id', 'aq.question_id')
              .whereRef('aq.attempt_id', '=', 'attempts.id')
              .where('q.course_id', '=', courseId)
              .select(eb.lit(1).as('one')),
          ),
        ]),
      );
    if (userId) query = query.where('user_id', '=', userId);
    const result = await query.executeTakeFirst();
    return Number(result.numUpdatedRows);
  }
}
