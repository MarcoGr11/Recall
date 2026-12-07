// Pg*Repository (Outbound, табл. 2.11): реалізації портів репозиторіїв на Kysely.
// Каркас: методи додаються разом з бізнес-логікою операцій; правила — §2.3.3
// (параметризовані запити, фільтр за courseId/userId, явний перелік полів).
/** @typedef {import('../../core/ports/index.js').IAntiCheatEventRepository} IAntiCheatEventRepository */
/** @typedef {import('../../core/ports/index.js').IAttemptRepository} IAttemptRepository */
/** @typedef {import('../../core/ports/index.js').IAuditLogRepository} IAuditLogRepository */
/** @typedef {import('../../core/ports/index.js').ICourseRepository} ICourseRepository */
/** @typedef {import('../../core/ports/index.js').IEmailTokenRepository} IEmailTokenRepository */
/** @typedef {import('../../core/ports/index.js').IGenerationJobRepository} IGenerationJobRepository */
/** @typedef {import('../../core/ports/index.js').IQuestionReadRepository} IQuestionReadRepository */
/** @typedef {import('../../core/ports/index.js').IQuestionWriteRepository} IQuestionWriteRepository */
/** @typedef {import('../../core/ports/index.js').IRefreshTokenRepository} IRefreshTokenRepository */
/** @typedef {import('../../core/ports/index.js').IReviewStateRepository} IReviewStateRepository */
/** @typedef {import('../../core/ports/index.js').IUserRepository} IUserRepository */

class PgRepository {
  /** @param {import('./transactionManager.js').PgTransactionManager} tx */
  constructor(tx) {
    this.tx = tx;
  }
}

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

/** Вид одноразового токена → таблиця (константа коду, не дані запиту). */
const EMAIL_TOKEN_TABLES = /** @type {const} */ ({
  verification: 'email_verification_tokens',
  reset: 'password_reset_tokens',
});

/** @implements {IEmailTokenRepository} */
export class PgEmailTokenRepository extends PgRepository {
  /** @type {IEmailTokenRepository['replace']} */
  async replace(kind, { userId, tokenHash, expiresAt }) {
    const db = this.tx.executor();
    const table = EMAIL_TOKEN_TABLES[kind];
    await db.deleteFrom(table).where('user_id', '=', userId).where('used_at', 'is', null).execute();
    await db
      .insertInto(table)
      .values({ user_id: userId, token_hash: tokenHash, expires_at: expiresAt })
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
/** @implements {ICourseRepository} */
export class PgCourseRepository extends PgRepository {}
/** @implements {IAttemptRepository} */
export class PgAttemptRepository extends PgRepository {}
/** @implements {IReviewStateRepository} */
export class PgReviewStateRepository extends PgRepository {}
/** @implements {IQuestionReadRepository} */
export class PgQuestionReadRepository extends PgRepository {}
/** @implements {IQuestionWriteRepository} */
export class PgQuestionWriteRepository extends PgRepository {}
/** @implements {IAntiCheatEventRepository} */
export class PgAntiCheatEventRepository extends PgRepository {}
/** @implements {IAuditLogRepository} */
export class PgAuditLogRepository extends PgRepository {
  /** @type {IAuditLogRepository['record']} */
  async record({ actorId, action, entity, entityId, meta }) {
    await this.tx
      .executor()
      .insertInto('audit_log')
      .values({ actor_id: actorId, action, entity, entity_id: entityId, meta: meta ?? null })
      .execute();
  }
}
/** @implements {IGenerationJobRepository} */
export class PgGenerationJobRepository extends PgRepository {}

/** @param {import('./transactionManager.js').PgTransactionManager} tx */
export function createRepositories(tx) {
  return {
    userRepository: new PgUserRepository(tx),
    refreshTokenRepository: new PgRefreshTokenRepository(tx),
    emailTokenRepository: new PgEmailTokenRepository(tx),
    courseRepository: new PgCourseRepository(tx),
    attemptRepository: new PgAttemptRepository(tx),
    reviewStateRepository: new PgReviewStateRepository(tx),
    questionReadRepository: new PgQuestionReadRepository(tx),
    questionWriteRepository: new PgQuestionWriteRepository(tx),
    antiCheatEventRepository: new PgAntiCheatEventRepository(tx),
    auditLogRepository: new PgAuditLogRepository(tx),
    generationJobRepository: new PgGenerationJobRepository(tx),
  };
}
