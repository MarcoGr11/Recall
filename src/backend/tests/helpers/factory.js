// Фабрика тестових даних для інтеграційних тестів: записи, для яких ще немає операцій API
// або які потрібні в обхід правил API (чернетки, зразки тестів, спроби, відповіді), і
// користувачі з підтвердженою поштою.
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
export async function createControlEvent(db, courseId, eventDate) {
  const { id } = await db
    .insertInto('control_events')
    .values({
      course_id: courseId,
      type: 'module',
      title: 'Модульна контрольна',
      event_date: eventDate,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return /** @type {string} */ (id);
}

/** Тема з випадковою позицією 100…499. @param {Db} db @param {string} courseId */
export async function createTopic(db, courseId, title = 'Тема') {
  const { id } = await db
    .insertInto('topics')
    .values({ course_id: courseId, title, position: 100 + Math.floor(Math.random() * 400) })
    .returning('id')
    .executeTakeFirstOrThrow();
  return /** @type {string} */ (id);
}

/**
 * Питання курсу: за замовчуванням нова тема, manual, draft; варіанти «Так» (правильний) і «Ні».
 * sourceTestId — тренувальне питання зразка (source_test).
 * @param {Db} db @param {string} courseId @param {string} authorId
 * @param {{ topicId?: string, status?: 'draft' | 'approved' | 'retired', sourceTestId?: string,
 *   stem?: string }} [o]
 */
export async function createQuestion(db, courseId, authorId, o = {}) {
  const { status = 'draft', sourceTestId } = o;
  const approved = status !== 'draft';
  const q = await db
    .insertInto('questions')
    .values({
      course_id: courseId,
      topic_id: o.topicId ?? (await createTopic(db, courseId)),
      type: 'single',
      status,
      source: sourceTestId ? 'source_test' : 'manual',
      source_test_id: sourceTestId ?? null,
      stem: o.stem ?? 'Що таке третя нормальна форма?',
      created_by: authorId,
      approved_by: approved ? authorId : null,
      approved_at: approved ? new Date() : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('question_options')
    .values([
      { question_id: q.id, text: 'Так', is_correct: true, position: 1 },
      { question_id: q.id, text: 'Ні', is_correct: false, position: 2 },
    ])
    .execute();
  return /** @type {string} */ (q.id);
}

/**
 * Зразок тесту заходу; метадані PDF фіктивні.
 * @param {Db} db @param {{ courseId: string, controlEventId: string, uploadedBy: string }} s
 */
export async function createSourceTest(db, { courseId, controlEventId, uploadedBy }) {
  const { id } = await db
    .insertInto('source_tests')
    .values({
      course_id: courseId,
      control_event_id: controlEventId,
      storage_key: crypto.randomUUID(),
      original_name: 'sample.pdf',
      size_bytes: 1024,
      page_count: 1,
      text_tokens: 100,
      content_sha256: Buffer.alloc(32),
      time_limit_minutes: 30,
      uploaded_by: uploadedBy,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return /** @type {string} */ (id);
}

/** Відповідь на питання спроби. @param {Db} db @param {{ attemptId: string, questionId: string }} a */
export async function createAnswer(db, { attemptId, questionId }) {
  const { id } = await db
    .insertInto('answers')
    .values({ attempt_id: attemptId, question_id: questionId, is_correct: true })
    .returning('id')
    .executeTakeFirstOrThrow();
  return /** @type {string} */ (id);
}

/**
 * Спроба: practice — з courseId; daily_plan — без курсу; mock_test — з courseId і
 * controlEventId; питання — questionIds.
 * @param {Db} db
 * @param {{ userId: string, mode: 'practice' | 'daily_plan' | 'mock_test', courseId?: string,
 *   controlEventId?: string, questionIds?: string[], status?: 'in_progress' | 'finished' }} a
 */
export async function createAttempt(
  db,
  { userId, mode, courseId, controlEventId, questionIds = [], status = 'in_progress' },
) {
  const now = Date.now();
  const { id } = await db
    .insertInto('attempts')
    .values({
      user_id: userId,
      mode,
      course_id: mode === 'daily_plan' ? null : courseId,
      control_event_id: mode === 'mock_test' ? controlEventId : null,
      status,
      started_at: new Date(now - 60_000),
      deadline_at: new Date(now + 3_600_000),
      finished_at: status === 'in_progress' ? null : new Date(now),
      result:
        status === 'in_progress'
          ? null
          : JSON.stringify({ correctCount: 0, totalQuestions: questionIds.length, topics: [] }),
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
        option_order: [1, 2],
      })
      .execute();
  return /** @type {string} */ (id);
}

/** @param {Db} db @param {string} id */
export const attemptStatus = async (db, id) =>
  (await db.selectFrom('attempts').select('status').where('id', '=', id).executeTakeFirstOrThrow())
    .status;
