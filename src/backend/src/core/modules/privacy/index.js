// Модуль privacy (табл. 2.2): PrivacyService. Власних таблиць немає.

/** Видалення облікового запису з псевдонімізацією; видалення подій за строком (SRS-FUN-48, 49). */
export class PrivacyService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IUserRepository} deps.userRepository
   * @param {import('../../ports/index.js').IAntiCheatEventRepository} deps.antiCheatEventRepository
   * @param {import('../../ports/index.js').IAuditLogRepository} deps.auditLogRepository
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   */
  constructor(deps) {
    this.deps = deps;
  }
}
