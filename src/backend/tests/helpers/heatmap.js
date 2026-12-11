// Курс для теплової карти: students студентів × topics тем × answers відповідей на тему
// (одна завершена спроба practice на студента). Вставка множинними SQL — швидко для 30 × 10 × 10.
import { sql } from 'kysely';
import { createCourse } from './db.js';
import { createUser } from './factory.js';

/**
 * @param {import('kysely').Kysely<any>} db
 * @param {{ students: number, topics: number, answers: number }} size
 * @returns {Promise<{ courseId: string, ownerId: string }>}
 */
export async function seedHeatmapCourse(db, { students, topics, answers }) {
  const tag = crypto.randomUUID().slice(0, 8);
  const ownerId = await createUser(db, { email: `hm-owner-${tag}@chnu.edu.ua` });
  const { id: courseId } = await createCourse(db, ownerId);
  await sql`
    WITH s AS (
      INSERT INTO users (email, display_name, password_hash, email_verified_at,
                         terms_version, terms_accepted_at)
      SELECT 'hm-' || ${tag} || '-' || i || '@chnu.edu.ua', 'Студент ' || lpad(i::text, 3, '0'),
             (SELECT password_hash FROM users WHERE id = ${ownerId}), now(),
             (SELECT terms_version FROM users WHERE id = ${ownerId}), now()
      FROM generate_series(1, ${students}) i RETURNING id
    )
    INSERT INTO course_members (course_id, user_id, role)
    SELECT ${courseId}, id, 'student' FROM s`.execute(db);
  await sql`
    INSERT INTO topics (course_id, title, position)
    SELECT ${courseId}, 'Тема ' || i, i FROM generate_series(1, ${topics}) i`.execute(db);
  await sql`
    WITH q AS (
      INSERT INTO questions (course_id, topic_id, type, status, source, stem, created_by,
                             approved_by, approved_at)
      SELECT ${courseId}, t.id, 'single', 'approved', 'manual', 'Питання ' || i, ${ownerId},
             ${ownerId}, now()
      FROM topics t, generate_series(1, ${answers}) i WHERE t.course_id = ${courseId}
      RETURNING id
    )
    INSERT INTO question_options (question_id, text, is_correct, position)
    SELECT id, o.text, o.correct, o.pos FROM q,
      (VALUES ('Так', true, 1), ('Ні', false, 2)) o(text, correct, pos)`.execute(db);
  await sql`
    WITH a AS (
      INSERT INTO attempts (user_id, mode, course_id, status, started_at, deadline_at,
                            finished_at, result)
      SELECT m.user_id, 'practice', ${courseId}, 'finished', now() - interval '2 hours',
             now() - interval '1 hour', now() - interval '90 minutes',
             '{"correctCount":0,"totalQuestions":0,"topics":[]}'::jsonb
      FROM course_members m WHERE m.course_id = ${courseId} AND m.role = 'student'
      RETURNING id
    ), aq AS (
      INSERT INTO attempt_questions (attempt_id, question_id, position, option_order)
      SELECT a.id, q.id, row_number() OVER (PARTITION BY a.id ORDER BY q.id), '{1,2}'
      FROM a, questions q WHERE q.course_id = ${courseId}
      RETURNING attempt_id, question_id
    )
    INSERT INTO answers (attempt_id, question_id, is_correct, answered_at)
    SELECT attempt_id, question_id, random() < 0.7,
           now() - interval '90 minutes' - random() * interval '20 minutes'
    FROM aq`.execute(db);
  return { courseId, ownerId };
}
