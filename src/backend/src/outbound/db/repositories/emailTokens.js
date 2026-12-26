import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IEmailTokenRepository} IEmailTokenRepository */

/** Вид одноразового токена → таблиця (константа коду, не дані запиту). */
const EMAIL_TOKEN_TABLES = /** @type {const} */ ({
  verification: 'email_verification_tokens',
  reset: 'password_reset_tokens',
});

/** @implements {IEmailTokenRepository} */
export class PgEmailTokenRepository extends PgRepository {
  /** @type {IEmailTokenRepository['insert']} */
  async insert(kind, { userId, tokenHash, expiresAt }) {
    await this.tx
      .executor()
      .insertInto(EMAIL_TOKEN_TABLES[kind])
      .values({ user_id: userId, token_hash: tokenHash, expires_at: expiresAt })
      .execute();
  }

  /** @type {IEmailTokenRepository['deleteUnused']} */
  async deleteUnused(kind, userId) {
    await this.tx
      .executor()
      .deleteFrom(EMAIL_TOKEN_TABLES[kind])
      .where('user_id', '=', userId)
      .where('used_at', 'is', null)
      .execute();
  }

  /** @type {IEmailTokenRepository['findForUpdate']} */
  findForUpdate(kind, tokenHash) {
    return this.tx
      .executor()
      .selectFrom(EMAIL_TOKEN_TABLES[kind])
      .select(['id', 'user_id', 'expires_at', 'used_at'])
      .where('token_hash', '=', tokenHash)
      .forUpdate()
      .executeTakeFirst();
  }

  /** @type {IEmailTokenRepository['markUsed']} */
  async markUsed(kind, id) {
    await this.tx
      .executor()
      .updateTable(EMAIL_TOKEN_TABLES[kind])
      .set({ used_at: new Date() })
      .where('id', '=', id)
      .execute();
  }
}
