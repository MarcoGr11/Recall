// Демонстраційні дані для розробки (не для production): курс з майбутніми заходами,
// завершений курс для режиму підтримки (SRS-FUN-58), 2 викладачі, 5 студентів, теми,
// затверджені питання, стани SM-2 з простроченим повторенням — план на день студента непорожній
// (SRS-FUN-20). Повторний запуск на непорожній БД нічого не змінює.
// Пароль користувачів — SEED_PASSWORD; без нього хеш випадковий (вхід неможливий).
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { hashPassword, TERMS_VERSION } from '../core/modules/identity/index.js';
import { createDb } from '../outbound/db/kysely.js';

/** Дата YYYY-MM-DD зі зсувом у днях від сьогодні (UTC). @param {number} days */
const day = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const COURSES = [
  {
    title: 'Бази даних (демо)',
    topics: ['Реляційна модель', 'SQL: вибірка даних', 'Нормалізація', 'Транзакції та ізоляція'],
    events: [
      { type: 'module', title: 'Модульна контрольна 1', date: 3, topics: [0, 1] },
      { type: 'exam', title: 'Екзамен', date: 30, topics: [0, 1, 2, 3] },
    ],
    // [тема, зсув next_review у днях, repetitions]: прострочені теми заходу через 3 дні;
    // теми 2 і 3 без стану — нові.
    reviews: [
      [0, -5, 1],
      [1, -2, 1],
    ],
  },
  {
    // Усі заходи в минулому → курс завершений, теми йдуть у режим підтримки.
    title: 'Алгоритми і структури даних (завершений, демо)',
    topics: ['Складність алгоритмів', 'Сортування', 'Графи'],
    events: [
      { type: 'credit', title: 'Залік', date: -40, topics: [0, 1] },
      { type: 'exam', title: 'Екзамен', date: -10, topics: [0, 1, 2] },
    ],
    // Прострочене повторення → кандидати підтримки.
    reviews: [
      [0, -1, 2],
      [1, -2, 2],
      [2, -3, 2],
    ],
  },
];

/** @param {import('kysely').Kysely<any>} db @param {{domain: string, password?: string}} opts */
export async function seed(db, { domain, password }) {
  // Друга лінія захисту (перша — loadEnv('seed')): демонстраційні дані не потрапляють у production.
  if (process.env.NODE_ENV === 'production') throw new Error('seed is development-only');
  const existing = await db.selectFrom('users').select('id').limit(1).executeTakeFirst();
  if (existing) return { skipped: true };

  return db.transaction().execute(async (tx) => {
    const passwordHash = await hashPassword(password ?? randomBytes(32).toString('base64url'));
    const now = new Date();
    const people = [
      ['teacher1', 'Викладач Перший'],
      ['teacher2', 'Викладач Другий'],
      ...[1, 2, 3, 4, 5].map((n) => [`student${n}`, `Студент ${n}`]),
    ];
    const users = await tx
      .insertInto('users')
      .values(
        people.map(([local, name]) => ({
          email: `${local}@${domain}`,
          email_verified_at: now,
          display_name: name,
          password_hash: passwordHash,
          terms_version: TERMS_VERSION,
          terms_accepted_at: now,
        })),
      )
      .returning(['id', 'email'])
      .execute();
    const id = (/** @type {string} */ local) =>
      users.find((u) => u.email.startsWith(`${local}@`))?.id;
    const [owner, coInstructor] = [id('teacher1'), id('teacher2')];
    const students = [1, 2, 3, 4, 5].map((n) => id(`student${n}`));

    for (const [ci, course] of COURSES.entries()) {
      const { id: courseId } = await tx
        .insertInto('courses')
        .values({ title: course.title, created_by: owner })
        .returning('id')
        .executeTakeFirstOrThrow();
      const enrolled = ci === 0 ? students : students.slice(0, 3);
      await tx
        .insertInto('course_members')
        .values([
          { course_id: courseId, user_id: owner, role: 'owner' },
          ...(ci === 0
            ? [{ course_id: courseId, user_id: coInstructor, role: 'co_instructor' }]
            : []),
          ...enrolled.map((user_id) => ({ course_id: courseId, user_id, role: 'student' })),
        ])
        .execute();

      const topics = await tx
        .insertInto('topics')
        .values(course.topics.map((title, i) => ({ course_id: courseId, title, position: i + 1 })))
        .returning('id')
        .execute();

      for (const ev of course.events) {
        const { id: eventId } = await tx
          .insertInto('control_events')
          .values({ course_id: courseId, type: ev.type, title: ev.title, event_date: day(ev.date) })
          .returning('id')
          .executeTakeFirstOrThrow();
        await tx
          .insertInto('control_event_topics')
          .values(
            ev.topics.map((t) => ({
              control_event_id: eventId,
              topic_id: topics[t].id,
              course_id: courseId,
            })),
          )
          .execute();
      }

      for (const [ti, topic] of topics.entries()) {
        for (let q = 1; q <= 4; q++) {
          const multi = q === 4;
          const { id: questionId } = await tx
            .insertInto('questions')
            .values({
              course_id: courseId,
              topic_id: topic.id,
              type: multi ? 'multi' : 'single',
              status: 'approved',
              source: 'manual',
              stem: `${course.topics[ti]}: демонстраційне питання ${q}`,
              explanation: 'Пояснення до демонстраційного питання.',
              created_by: owner,
              approved_by: owner,
              approved_at: now,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await tx
            .insertInto('question_options')
            .values(
              [1, 2, 3, 4].map((position) => ({
                question_id: questionId,
                text: `Варіант ${position}`,
                is_correct: position === 1 || (multi && position === 2),
                position,
              })),
            )
            .execute();
        }
      }

      await tx
        .insertInto('review_states')
        .values(
          enrolled.flatMap((user_id) =>
            course.reviews.map(([t, offset, repetitions]) => ({
              user_id,
              topic_id: topics[t].id,
              ef: 2.5,
              interval_days: repetitions === 1 ? 1 : 6,
              repetitions,
              next_review: day(offset),
              last_quality: 4,
              reviewed_on: day(offset - (repetitions === 1 ? 1 : 6)),
            })),
          ),
        )
        .execute();
    }
    return { skipped: false, users: users.length, courses: COURSES.length };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = loadEnv('seed');
  const logger = createLogger({ level: env.LOG_LEVEL, name: 'seed' });
  const db = createDb({ connectionString: env.DATABASE_URL, max: 1 });
  try {
    const result = await seed(db, {
      domain: env.ALLOWED_EMAIL_DOMAINS[0],
      password: env.SEED_PASSWORD,
    });
    logger.info({ ...result, loginEnabled: Boolean(env.SEED_PASSWORD) }, 'seed');
  } finally {
    await db.destroy();
  }
}
