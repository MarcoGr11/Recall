// Підключення до PostgreSQL 16 через Kysely + pg (§2.7). Пул: Backend API — 10,
// Generation Worker — 5 з'єднань (§2.1.2, бюджет з'єднань). Тайм-аути — §2.5.1.
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

// date повертається рядком YYYY-MM-DD без перетворення часового поясу.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

/** @typedef {{ connectionTimeoutMillis?: number, statement_timeout?: number,
 *   query_timeout?: number }} DbTimeouts */

/**
 * Тайм-аути з'єднань (§2.5.1, 14-DevOps). statement_timeout 5 с: найважчий запит (теплова
 * карта) — 29 мс на 540 тис. відповідей, запас понад 100 разів. query_timeout на 1 с довший — спрацьовує,
 * коли сервер не відповідає зовсім (пауза, розрив мережі) і statement_timeout не діє.
 * connectionTimeoutMillis 2 с — вільного з'єднання немає або сервер недоступний.
 */
/** @type {Readonly<Required<DbTimeouts>>} */
export const DB_TIMEOUTS = Object.freeze({
  connectionTimeoutMillis: 2000,
  statement_timeout: 5000,
  query_timeout: 6000,
});

/**
 * jit = off: запити API короткі, компіляція плану довша за виконання (BR-24).
 * onError — розрив простою з'єднання пулу з боку сервера: без обробника pg-pool породжує
 * необроблену подію 'error' і процес завершується; пул сам замінює з'єднання.
 * @param {{ connectionString: string, max: number, timeouts?: DbTimeouts,
 *   onError?: (err: Error) => void }} options
 * @returns {Kysely<any>}
 */
export function createDb({ connectionString, max, timeouts = DB_TIMEOUTS, onError = () => {} }) {
  const pool = new pg.Pool({ connectionString, max, options: '-c jit=off', ...timeouts });
  pool.on('error', onError);
  return new Kysely({ dialect: new PostgresDialect({ pool }) });
}
