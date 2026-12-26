// PgCoursePurgeRepository: остаточне видалення рядків курсу після строку зберігання
// (SRS-FUN-66, BR-12). Рядки видаляються порціями в окремих транзакціях: курс уже недоступний,
// тому перерване очищення продовжує наступний запуск, а statement_timeout не перевищується.
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').ICoursePurgeRepository} ICoursePurgeRepository */

const BATCH = 200;

/** @implements {ICoursePurgeRepository} */
export class PgCoursePurgeRepository extends PgRepository {
  /** @type {ICoursePurgeRepository['listDeletedBefore']} */
  async listDeletedBefore(before, limit) {
    const rows = await this.tx
      .executor()
      .selectFrom('courses')
      .select('id')
      .where('deleted_at', '<', before)
      .orderBy('deleted_at')
      .limit(limit)
      .execute();
    return rows.map((r) => r.id);
  }

  /** @type {ICoursePurgeRepository['storageKeys']} */
  async storageKeys(courseId) {
    const { rows } = await sql`
      SELECT storage_key FROM lecture_materials WHERE course_id = ${courseId}
      UNION ALL
      SELECT storage_key FROM source_tests WHERE course_id = ${courseId}`.execute(
      this.tx.executor(),
    );
    return rows.map((r) => /** @type {any} */ (r).storage_key);
  }

  /** @type {ICoursePurgeRepository['purge']} */
  async purge(courseId) {
    await this.#drain(
      sql`SELECT id FROM attempts WHERE course_id = ${courseId} LIMIT ${BATCH}`,
      (ids) => [
        sql`DELETE FROM answers WHERE attempt_id = ANY(${ids})`,
        sql`DELETE FROM attempts WHERE id = ANY(${ids})`,
      ],
    );
    // daily_plan охоплює кілька курсів: видаляються лише питання цього курсу, знімок результату
    // перераховується за рештою тем, спроба без питань видаляється.
    const own = sql`(SELECT id FROM questions WHERE course_id = ${courseId})`;
    await this.#drain(
      sql`SELECT DISTINCT aq.attempt_id AS id FROM attempt_questions aq
          JOIN questions q ON q.id = aq.question_id
          WHERE q.course_id = ${courseId} LIMIT ${BATCH}`,
      (ids) => [
        sql`DELETE FROM answers WHERE attempt_id = ANY(${ids}) AND question_id IN ${own}`,
        sql`DELETE FROM attempt_questions WHERE attempt_id = ANY(${ids}) AND question_id IN ${own}`,
        sql`DELETE FROM attempts a WHERE a.id = ANY(${ids})
            AND NOT EXISTS (SELECT FROM attempt_questions aq WHERE aq.attempt_id = a.id)`,
        sql`UPDATE attempts a SET result = (
              SELECT jsonb_build_object(
                'correctCount', COALESCE(sum((t ->> 'correct')::int), 0),
                'totalQuestions', COALESCE(sum((t ->> 'total')::int), 0),
                'topics', COALESCE(jsonb_agg(t ORDER BY n), '[]'))
              FROM jsonb_array_elements(a.result -> 'topics') WITH ORDINALITY AS x (t, n)
              WHERE (t ->> 'topicId')::uuid NOT IN
                (SELECT id FROM topics WHERE course_id = ${courseId}))
            WHERE a.id = ANY(${ids}) AND a.result IS NOT NULL`,
      ],
    );
    await this.#drain(
      sql`SELECT id FROM questions WHERE course_id = ${courseId} LIMIT ${BATCH}`,
      (ids) => [
        sql`UPDATE questions SET replaces_question_id = NULL WHERE replaces_question_id = ANY(${ids})`,
        sql`DELETE FROM question_reports WHERE question_id = ANY(${ids})`,
        sql`DELETE FROM questions WHERE id = ANY(${ids})`,
      ],
    );
    const topics = sql`(SELECT id FROM topics WHERE course_id = ${courseId})`;
    const events = sql`(SELECT id FROM control_events WHERE course_id = ${courseId})`;
    await this.#all([
      sql`DELETE FROM review_states WHERE topic_id IN ${topics}`,
      sql`DELETE FROM mastery_confirmations WHERE topic_id IN ${topics}`,
      sql`DELETE FROM mock_tests WHERE control_event_id IN ${events}`,
      sql`DELETE FROM generation_jobs WHERE course_id = ${courseId}`,
      sql`DELETE FROM source_tests WHERE course_id = ${courseId}`,
      sql`DELETE FROM lecture_materials WHERE course_id = ${courseId}`,
      sql`DELETE FROM control_events WHERE course_id = ${courseId}`,
      sql`DELETE FROM topics WHERE course_id = ${courseId}`,
      sql`DELETE FROM invite_codes WHERE course_id = ${courseId}`,
      sql`DELETE FROM course_members WHERE course_id = ${courseId}`,
      sql`DELETE FROM courses WHERE id = ${courseId} AND deleted_at IS NOT NULL`,
    ]);
  }

  /** Запити однієї порції — в одній транзакції. @param {import('kysely').RawBuilder<unknown>[]} queries */
  #all(queries) {
    return this.tx.run(async () => {
      for (const q of queries) await q.execute(this.tx.executor());
    });
  }

  /**
   * Повторює порцію, доки select повертає ідентифікатори.
   * @param {import('kysely').RawBuilder<unknown>} select
   * @param {(ids: string[]) => import('kysely').RawBuilder<unknown>[]} queries
   */
  async #drain(select, queries) {
    for (;;) {
      const { rows } = await select.execute(this.tx.executor());
      if (!rows.length) return;
      await this.#all(queries(rows.map((r) => /** @type {any} */ (r).id)));
    }
  }
}
