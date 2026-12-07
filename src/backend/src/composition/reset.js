// Скидання БД розробки: відкат усіх міграцій, повторне застосування, seed.
// У production заборонено (loadEnv('seed') відхиляє NODE_ENV=production).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { FileMigrationProvider, Migrator, NO_MIGRATIONS } from 'kysely/migration';
import { loadEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { createDb } from '../outbound/db/kysely.js';
import { MIGRATIONS_DIR } from './migrate.js';
import { seed } from './seed.js';

const env = loadEnv('seed');
const logger = createLogger({ level: env.LOG_LEVEL, name: 'reset' });
const db = createDb({ connectionString: env.DATABASE_URL, max: 1 });
const migrator = new Migrator({
  db,
  provider: new FileMigrationProvider({ fs, path, migrationFolder: MIGRATIONS_DIR }),
});
try {
  for (const step of [() => migrator.migrateTo(NO_MIGRATIONS), () => migrator.migrateToLatest()]) {
    const { error } = await step();
    if (error) throw error;
  }
  const result = await seed(db, {
    domain: env.ALLOWED_EMAIL_DOMAINS[0],
    password: env.SEED_PASSWORD,
  });
  logger.info({ ...result, loginEnabled: Boolean(env.SEED_PASSWORD) }, 'database reset');
} catch (err) {
  logger.error({ err }, 'reset failed');
  process.exitCode = 1;
} finally {
  await db.destroy();
}
