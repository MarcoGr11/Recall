import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IUserRepository} IUserRepository */

const USER_FIELDS = /** @type {const} */ ([
  'id',
  'email',
  'display_name',
  'email_verified_at',
  'terms_version',
  'terms_accepted_at',
  'created_at',
]);

/** @implements {IUserRepository} */
export class PgUserRepository extends PgRepository {
  /** @param {string} email */
  findByEmail(email) {
    return this.tx
      .executor()
      .selectFrom('users')
      .select([...USER_FIELDS, 'password_hash'])
      .where('email', '=', email) // citext: без урахування регістру
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
  }

  /** @param {string} id */
  findById(id) {
    return this.tx
      .executor()
      .selectFrom('users')
      .select(USER_FIELDS)
      .where('id', '=', id)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
  }

  /** @type {IUserRepository['lockActive']} */
  lockActive(id, mode) {
    const query = this.tx
      .executor()
      .selectFrom('users')
      .select('id')
      .where('id', '=', id)
      .where('deleted_at', 'is', null);
    return (mode === 'update' ? query.forUpdate() : query.forShare()).executeTakeFirst();
  }

  /** @type {IUserRepository['insertIfAbsent']} */
  async insertIfAbsent({ email, displayName, passwordHash, termsVersion }) {
    const row = await this.tx
      .executor()
      .insertInto('users')
      .values({
        email,
        display_name: displayName,
        password_hash: passwordHash,
        terms_version: termsVersion,
        terms_accepted_at: new Date(),
      })
      .onConflict((oc) => oc.column('email').doNothing())
      .returning('id')
      .executeTakeFirst();
    return row?.id;
  }

  /** @param {string} id */
  async markEmailVerified(id) {
    await this.tx
      .executor()
      .updateTable('users')
      .set({ email_verified_at: new Date(), updated_at: new Date() })
      .where('id', '=', id)
      .where('email_verified_at', 'is', null)
      .execute();
  }

  /** @param {string} id @param {string} passwordHash */
  async setPasswordHash(id, passwordHash) {
    await this.tx
      .executor()
      .updateTable('users')
      .set({ password_hash: passwordHash, updated_at: new Date() })
      .where('id', '=', id)
      .execute();
  }

  /** @type {IUserRepository['ownsCourses']} */
  async ownsCourses(id) {
    const row = await this.tx
      .executor()
      .selectFrom('course_members as m')
      .innerJoin('courses as c', 'c.id', 'm.course_id')
      .where('m.user_id', '=', id)
      .where('m.role', '=', 'owner')
      .where('c.deleted_at', 'is', null)
      .select('m.course_id')
      .executeTakeFirst();
    return row !== undefined;
  }

  /** @type {IUserRepository['pseudonymize']} */
  async pseudonymize(id) {
    const db = this.tx.executor();
    await db
      .deleteFrom('attempt_events')
      .where('attempt_id', 'in', db.selectFrom('attempts').select('id').where('user_id', '=', id))
      .execute();
    for (const table of /** @type {const} */ ([
      'review_states',
      'mastery_confirmations',
      'email_verification_tokens',
      'password_reset_tokens',
    ]))
      await db.deleteFrom(table).where('user_id', '=', id).execute();
    const members = await db
      .deleteFrom('course_members')
      .where('user_id', '=', id)
      .returning('course_id')
      .execute();
    await db
      .updateTable('users')
      .set({
        email: `deleted-${id}@invalid`,
        display_name: 'Видалений користувач',
        password_hash: '!', // не є PHC-рядком: вхід неможливий
        deleted_at: new Date(),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    return members.map((m) => m.course_id);
  }

  /** @param {string} id @param {string} termsVersion */
  async acceptTerms(id, termsVersion) {
    await this.tx
      .executor()
      .updateTable('users')
      .set({ terms_version: termsVersion, terms_accepted_at: new Date(), updated_at: new Date() })
      .where('id', '=', id)
      .execute();
  }
}
