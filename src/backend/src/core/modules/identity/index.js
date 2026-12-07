// Модуль identity (табл. 2.2): AuthService. Таблиці: users, email_verification_tokens,
// password_reset_tokens, refresh_tokens.
import { NotImplementedError } from '../../errors/index.js';

/**
 * Реєстрація з перевіркою домену пошти, підтвердження пошти, вхід, ротація refresh-токенів
 * з reuse detection, відновлення пароля, умови використання (табл. 2.11).
 */
export class AuthService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IUserRepository} deps.userRepository
   * @param {import('../../ports/index.js').IRefreshTokenRepository} deps.refreshTokenRepository
   * @param {import('../../ports/index.js').IEmailTokenRepository} deps.emailTokenRepository
   * @param {import('../../ports/index.js').IMailSender} deps.mailSender
   * @param {import('../../ports/index.js').IAuditLogRepository} deps.auditLogRepository
   * @param {string[]} deps.allowedEmailDomains
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * Перевірка прийняття поточної версії умов використання (SRS-FUN-82) → terms-not-accepted.
   * @param {string} _userId
   * @returns {Promise<void>}
   */
  async assertTermsAccepted(_userId) {
    throw new NotImplementedError('AuthService.assertTermsAccepted');
  }
}
