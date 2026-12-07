// Підключення до PostgreSQL 16 через Kysely + pg (§2.7). Пул: Backend API — 10,
// Generation Worker — 5 з'єднань (§2.1.2, бюджет з'єднань).
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

// date повертається рядком YYYY-MM-DD без перетворення часового поясу.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

/**
 * @param {{ connectionString: string, max: number }} options
 * @returns {Kysely<any>}
 */
export function createDb({ connectionString, max }) {
  return new Kysely({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, max }) }),
  });
}
