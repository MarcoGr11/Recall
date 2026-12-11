// Одноразовий сервіс migrate (§2.2.2): Kysely Migrator до запуску api і worker.
// Підключення — роль recall_migrator (DDL).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { loadEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { createDb } from '../outbound/db/kysely.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../outbound/db/migrations', import.meta.url));

/** @param {import('kysely').Kysely<any>} db */
export const createMigrator = (db) =>
  new Migrator({
    db,
    provider: new FileMigrationProvider({ fs, path, migrationFolder: MIGRATIONS_DIR }),
  });

/** @param {import('kysely').Kysely<any>} db */
export async function migrateToLatest(db) {
  const { error, results } = await createMigrator(db).migrateToLatest();
  return { error, results: results ?? [] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = loadEnv('migrate');
  const logger = createLogger({ level: env.LOG_LEVEL, name: 'migrate' });
  // Без тайм-аутів запитів: міграція даних може тривати довше 5 с (транзакція відкочується лише за помилкою).
  const db = createDb({ connectionString: env.DATABASE_URL, max: 1, timeouts: {} });
  const { error, results } = await migrateToLatest(db);
  for (const r of results)
    logger.info({ migration: r.migrationName, status: r.status }, 'migration');
  await db.destroy();
  if (error) {
    logger.error({ err: error }, 'migration failed');
    process.exit(1);
  }
  logger.info({ applied: results.length }, 'migrations up to date');
}
