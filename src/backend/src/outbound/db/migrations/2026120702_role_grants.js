// Мінімальні права ролей PostgreSQL (§2.4 «Інфраструктура»). Ролі створює init-скрипт
// docker/postgres/initdb; власник таблиць — recall_migrator (виконує міграції).
//   recall_app    — DML для Backend API; audit_log — лише INSERT і SELECT;
//   recall_worker — генерація (generation_jobs, чернетки питань) і задачі maintenance
//                   (завершення прострочених спроб з оновленням ReviewState, видалення
//                   подій антисписування за строком, §2.3.2).
// Без ролей (наприклад, тестова БД) міграція нічого не змінює.
import { sql } from 'kysely';

/** @param {import('kysely').Kysely<any>} db */
export async function up(db) {
  await sql`
    DO $$
    BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'recall_app') THEN
        GRANT USAGE ON SCHEMA public TO recall_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON
          users, email_verification_tokens, password_reset_tokens, refresh_tokens,
          courses, course_members, invite_codes, topics, control_events, control_event_topics,
          lecture_materials, source_tests, source_test_structure, mock_tests,
          generation_jobs, questions, question_options, question_reports,
          attempts, attempt_questions, answers, answer_options, review_states,
          attempt_events, mastery_confirmations
          TO recall_app;
        GRANT SELECT, INSERT ON audit_log TO recall_app;
      END IF;

      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'recall_worker') THEN
        GRANT USAGE ON SCHEMA public TO recall_worker;
        GRANT SELECT ON
          courses, course_members, topics, control_events, control_event_topics,
          lecture_materials, source_tests, source_test_structure, question_options,
          attempt_questions, answers
          TO recall_worker;
        GRANT SELECT, UPDATE ON generation_jobs, attempts TO recall_worker;
        GRANT SELECT, INSERT ON questions, question_options TO recall_worker;
        GRANT SELECT, INSERT, UPDATE ON review_states TO recall_worker;
        GRANT SELECT, DELETE ON attempt_events TO recall_worker;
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
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'recall_app') THEN
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM recall_app;
      END IF;
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'recall_worker') THEN
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM recall_worker;
      END IF;
    END
    $$;
  `.execute(db);
}
