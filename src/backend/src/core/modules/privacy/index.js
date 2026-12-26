// Модуль privacy (табл. 2.2): PrivacyService. Власних таблиць немає.
import { DomainError } from '../../errors/index.js';

/** Видалення облікового запису з псевдонімізацією (SRS-FUN-48, GAP-15, GAP-51). */
export class PrivacyService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IUserRepository} deps.userRepository
   * @param {import('../../ports/index.js').IRefreshTokenRepository} deps.refreshTokenRepository
   * @param {import('../../ports/index.js').IAuditLogRepository} deps.auditLogRepository
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').ICourseRooms} [deps.courseRooms]
   * @param {(userId: string, password: string) => Promise<void>} deps.reauthenticate
   *   повторна автентифікація паролем (identity), 403 reauthentication-failed
   * @param {(userId: string) => Promise<void>} deps.revokeAccess
   *   access-токени і з'єднання Socket.io користувача перестають діяти (identity)
   * @param {(userId: string) => Promise<void>} deps.expireAttempts
   *   незавершені спроби користувача → expired без оновлення ReviewState (testing, §2.8.1)
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * Пароль → 403; owner невидаленого курсу → 409 owner-has-courses. В одній транзакції:
   * незавершені спроби → expired; членство, ReviewState, підтвердження засвоєння, події
   * антисписування і токени пошти видаляються; refresh-токени відкликаються; пошта й ім'я
   * замінюються псевдонімом. Спроби і відповіді лишаються в агрегатах курсу через users.id.
   * @param {string} userId @param {string} password
   */
  async deleteAccount(userId, password) {
    await this.deps.reauthenticate(userId, password);
    const { userRepository: users } = this.deps;
    const courseIds = await this.deps.transactionManager.run(async () => {
      // FOR UPDATE рядка users: приєднання, створення і передача курсу чекають на COMMIT (BR-10).
      if (!(await users.lockActive(userId, 'update'))) throw new DomainError('unauthorized');
      if (await users.ownsCourses(userId)) throw new DomainError('owner-has-courses');
      await this.deps.expireAttempts(userId);
      await this.deps.refreshTokenRepository.revokeAllForUser(userId);
      const ids = await users.pseudonymize(userId);
      await this.deps.auditLogRepository.record({
        actorId: userId,
        action: 'delete',
        entity: 'user',
        entityId: userId,
        meta: { courseIds: ids },
      });
      return ids;
    });
    await this.deps.revokeAccess(userId);
    // Після COMMIT з'єднання co_instructor залишають кімнати курсів (SRS-FUN-44).
    for (const courseId of courseIds) this.deps.courseRooms?.removeUser(courseId, userId);
  }
}
