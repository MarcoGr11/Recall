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
