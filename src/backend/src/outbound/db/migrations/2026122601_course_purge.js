// Остаточне очищення видалених курсів (SRS-FUN-66, BR-12): права ролі recall_worker на
// видалення рядків курсу (без users і audit_log) та індекси зовнішніх ключів, без яких
// видалення кожного питання переглядає всі відповіді.
import { sql } from 'kysely';

/** @param {import('kysely').Kysely<any>} db */
export async function up(db) {
  await sql`
    CREATE INDEX attempt_questions_question_idx ON attempt_questions (question_id);
    CREATE INDEX answer_options_question_option_idx ON answer_options (question_id, option_id);
    DO $$
    BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'recall_worker') THEN
        GRANT SELECT ON question_reports, mastery_confirmations, mock_tests, invite_codes
          TO recall_worker;
        GRANT DELETE ON
          courses, course_members, invite_codes, topics, control_events, lecture_materials,
          source_tests, mock_tests, generation_jobs, questions, question_reports,
          attempts, attempt_questions, answers, review_states, mastery_confirmations
          TO recall_worker;
        GRANT UPDATE (replaces_question_id) ON questions TO recall_worker;
      END IF;
    END
    $$;
  `.execute(db);
}

/** @param {import('kysely').Kysely<any>} db */
export async function down(db) {
  await sql`
    DO $$
    BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'recall_worker') THEN
        REVOKE UPDATE (replaces_question_id) ON questions FROM recall_worker;
        REVOKE DELETE ON
          courses, course_members, invite_codes, topics, control_events, lecture_materials,
          source_tests, mock_tests, generation_jobs, questions, question_reports,
          attempts, attempt_questions, answers, review_states, mastery_confirmations
          FROM recall_worker;
        REVOKE SELECT ON question_reports, mastery_confirmations, mock_tests, invite_codes
          FROM recall_worker;
      END IF;
    END
    $$;
    DROP INDEX answer_options_question_option_idx, attempt_questions_question_idx;
  `.execute(db);
}
