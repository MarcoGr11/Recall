import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IRefreshTokenRepository} IRefreshTokenRepository */

/** @implements {IRefreshTokenRepository} */
export class PgRefreshTokenRepository extends PgRepository {
  /** @type {IRefreshTokenRepository['insert']} */
  async insert({ userId, familyId, tokenHash, expiresAt }) {
    const { id } = await this.tx
      .executor()
      .insertInto('refresh_tokens')
      .values({
        user_id: userId,
        family_id: familyId,
        token_hash: tokenHash,
        expires_at: expiresAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  /** @param {Buffer} tokenHash */
  findForUpdate(tokenHash) {
    return this.tx
      .executor()
      .selectFrom('refresh_tokens')
      .select(['id', 'user_id', 'family_id', 'expires_at', 'revoked_at', 'replaced_by'])
      .where('token_hash', '=', tokenHash)
      .forUpdate()
      .executeTakeFirst();
  }

  /** @param {string} id @param {string} replacedBy */
  async markRotated(id, replacedBy) {
    await this.tx
      .executor()
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date(), replaced_by: replacedBy })
      .where('id', '=', id)
      .execute();
  }

  /** @param {string} familyId */
  async revokeFamily(familyId) {
    await this.tx
      .executor()
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date() })
      .where('family_id', '=', familyId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  /** @param {string} userId */
  async revokeAllForUser(userId) {
    await this.tx
      .executor()
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date() })
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  /** @param {string} userId @param {Buffer} tokenHash */
  async findFamily(userId, tokenHash) {
    const row = await this.tx
      .executor()
      .selectFrom('refresh_tokens')
      .select('family_id')
      .where('token_hash', '=', tokenHash)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return row?.family_id;
  }
}
