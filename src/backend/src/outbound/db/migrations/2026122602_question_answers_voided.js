// BR-06 (рев'ю 11.12.2026): вилучення з voidAnswers зберігається в питанні, щоб відповідь у спробі,
// що триває, позначалася voided так само, як наявні відповіді (AF-01F, SRS-FUN-63).
import { sql } from 'kysely';

/** @param {import('kysely').Kysely<any>} db */
export async function up(db) {
  await sql`
    ALTER TABLE questions ADD COLUMN answers_voided boolean NOT NULL DEFAULT false,
      ADD CONSTRAINT questions_answers_voided_check CHECK (NOT answers_voided OR status = 'retired');
  `.execute(db);
}

/** @param {import('kysely').Kysely<any>} db */
export async function down(db) {
  await sql`ALTER TABLE questions DROP COLUMN answers_voided;`.execute(db);
}
