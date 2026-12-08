// Збережений результат спроби (§2.8.1 крок 3): знімок AttemptResult без розбору питань
// записує алгоритм завершення; повторне завершення повертає його без перерахунку.
import { sql } from 'kysely';

/** @param {import('kysely').Kysely<any>} db */
export async function up(db) {
  await sql`
    ALTER TABLE attempts
      ADD COLUMN result jsonb,
      ADD CONSTRAINT attempts_result_check CHECK ((status = 'in_progress') = (result IS NULL));
  `.execute(db);
}

/** @param {import('kysely').Kysely<any>} db */
export async function down(db) {
  await sql`ALTER TABLE attempts DROP COLUMN result`.execute(db);
}
