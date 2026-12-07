// Фабрика тестових даних для інтеграційних тестів: записи, для яких ще немає операцій API
// (контрольні заходи, теми, питання, спроби), і користувачі з підтвердженою поштою.
import { hashPassword, TERMS_VERSION } from '../../src/core/modules/identity/index.js';

/** @typedef {import('kysely').Kysely<any>} Db */

/** @type {Map<string, Promise<string>>} */
const hashes = new Map();

/** @param {Db} db @param {{ email: string, displayName?: string, password?: string }} u */
export async function createUser(
  db,
  { email, displayName = 'Користувач', password = 'Kv9#plume-river' },
) {
  if (!hashes.has(password)) hashes.set(password, hashPassword(password));
  const { id } = await db
    .insertInto('users')
    .values({
      email,
      display_name: displayName,
      password_hash: await hashes.get(password),
      email_verified_at: new Date(),
      terms_version: TERMS_VERSION,
      terms_accepted_at: new Date(),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return /** @type {string} */ (id);
}

/** @param {Db} db @param {string} courseId @param {string} eventDate YYYY-MM-DD */
export const createControlEvent = (db, courseId, eventDate) =>
  db
    .insertInto('control_events')
    .values({
      course_id: courseId,
      type: 'module',
      title: 'Модульна контрольна',
      event_date: eventDate,
    })
    .execute();

/** Тема і питання курсу (manual, draft). @param {Db} db @param {string} courseId @param {string} authorId */
export async function createQuestion(db, courseId, authorId) {
  const topic = await db
    .insertInto('topics')
    .values({ course_id: courseId, title: 'Тема', position: 100 + Math.floor(Math.random() * 400) })
    .returning('id')
    .executeTakeFirstOrThrow();
  const q = await db
    .insertInto('questions')
    .values({
      course_id: courseId,
      topic_id: topic.id,
      type: 'single',
      source: 'manual',
      stem: 'Що таке третя нормальна форма?',
      created_by: authorId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return /** @type {string} */ (q.id);
}

/**
 * Спроба: practice — з courseId; daily_plan — без курсу, з питаннями questionIds.
 * @param {Db} db
 * @param {{ userId: string, mode: 'practice' | 'daily_plan', courseId?: string,
 *   questionIds?: string[], status?: 'in_progress' | 'finished' }} a
 */
export async function createAttempt(
  db,
  { userId, mode, courseId, questionIds = [], status = 'in_progress' },
) {
  const now = Date.now();
  const { id } = await db
    .insertInto('attempts')
    .values({
      user_id: userId,
      mode,
      course_id: mode === 'daily_plan' ? null : courseId,
      status,
      started_at: new Date(now - 60_000),
      deadline_at: new Date(now + 3_600_000),
      finished_at: status === 'in_progress' ? null : new Date(now),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  for (const [i, questionId] of questionIds.entries())
    await db
      .insertInto('attempt_questions')
      .values({
        attempt_id: id,
        question_id: questionId,
        position: i + 1,
        option_order: [1, 2, 3, 4],
      })
      .execute();
  return /** @type {string} */ (id);
}

/** @param {Db} db @param {string} id */
export const attemptStatus = async (db, id) =>
  (await db.selectFrom('attempts').select('status').where('id', '=', id).executeTakeFirstOrThrow())
    .status;
