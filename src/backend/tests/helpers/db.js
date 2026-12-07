// Інтеграційні тести: справжні PostgreSQL і Redis. За замовчуванням — контейнери docker compose
// розробки (БД recall_test, trust); у CI — змінні TEST_* з паролями (як у production).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { NO_MIGRATIONS } from 'kysely/migration';
import { createMigrator } from '../../src/composition/migrate.js';
import { createDb } from '../../src/outbound/db/kysely.js';

const local = (/** @type {string} */ role) => `postgres://${role}@127.0.0.1:5433/recall_test`;
export const TEST_DB = Object.freeze({
  migrator: process.env.TEST_DATABASE_URL ?? local('recall_migrator'),
  app: process.env.TEST_APP_DATABASE_URL ?? local('recall_app'),
  worker: process.env.TEST_WORKER_DATABASE_URL ?? local('recall_worker'),
});
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15';
export const BACKEND_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export const connect = (/** @type {keyof typeof TEST_DB} */ role = 'migrator') =>
  createDb({ connectionString: TEST_DB[role], max: 2 });

/** Порожня схема з усіма міграціями (down до нуля, потім up). */
export async function freshSchema() {
  const db = connect();
  const migrator = createMigrator(db);
  for (const step of [() => migrator.migrateTo(NO_MIGRATIONS), () => migrator.migrateToLatest()]) {
    const { error } = await step();
    if (error) throw error;
  }
  return db;
}

/** Очищення даних між тестами без зміни схеми. @param {import('kysely').Kysely<any>} db */
export async function truncateAll(db) {
  const { rows } = await sql`SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT LIKE 'kysely_%'`.execute(db);
  await sql`TRUNCATE ${sql.join(rows.map((r) => sql.table(/** @type {any} */ (r).tablename)))} CASCADE`.execute(
    db,
  );
}

/** Кількість рядків у кожній таблиці. @param {import('kysely').Kysely<any>} db */
export async function rowCounts(db) {
  const { rows } = await sql`SELECT relname, n_live_tup FROM pg_stat_user_tables`.execute(db);
  /** @type {Record<string, number>} */
  const counts = {};
  for (const { relname } of /** @type {any[]} */ (rows)) {
    if (relname.startsWith('kysely_')) continue;
    const r = await db
      .selectFrom(relname)
      .select((e) => e.fn.countAll().as('n'))
      .executeTakeFirst();
    counts[relname] = Number(r?.n);
  }
  return counts;
}

/** Запуск CLI-скрипта бекенду з власним середовищем (як у контейнері). */
export function runScript(/** @type {string} */ script, /** @type {Record<string, string>} */ env) {
  return spawnSync(process.execPath, [script], {
    cwd: BACKEND_ROOT,
    env: { PATH: process.env.PATH, LOG_LEVEL: 'warn', ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

// --- Фабрики (фіктивний хеш — не пароль) ---
const HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
let n = 0;

/** @param {import('kysely').Kysely<any>} db @param {Record<string, unknown>} [overrides] */
export const createUser = (db, overrides = {}) =>
  db
    .insertInto('users')
    .values({
      email: `user${++n}@chnu.edu.ua`,
      display_name: `Користувач ${n}`,
      password_hash: HASH,
      terms_version: '2026-11',
      terms_accepted_at: new Date(),
      ...overrides,
    })
    .returning(['id', 'email'])
    .executeTakeFirstOrThrow();

/** @param {import('kysely').Kysely<any>} db @param {string} ownerId */
export async function createCourse(db, ownerId) {
  const course = await db
    .insertInto('courses')
    .values({ title: `Курс ${++n}`, created_by: ownerId })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('course_members')
    .values({ course_id: course.id, user_id: ownerId, role: 'owner' })
    .execute();
  return course;
}
