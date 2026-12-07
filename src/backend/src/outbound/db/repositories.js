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

/** @implements {IUserRepository} */
export class PgUserRepository extends PgRepository {}
/** @implements {IRefreshTokenRepository} */
export class PgRefreshTokenRepository extends PgRepository {}
/** @implements {IEmailTokenRepository} */
export class PgEmailTokenRepository extends PgRepository {}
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
export class PgAuditLogRepository extends PgRepository {}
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
