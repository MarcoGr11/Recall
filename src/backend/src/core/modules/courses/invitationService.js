// InvitationService (табл. 2.11): коди запрошення — створення, перелік, відкликання,
// приєднання (SRS-FUN-04, SRS-FUN-05); одноразовість коду co_instructor під SELECT … FOR UPDATE.
import { DomainError } from '../../errors/index.js';
import { generateInviteCode, inviteExpiry, isInviteUsable, toInviteCode, toPage } from './rules.js';

/** Повторні спроби при збігу випадкового коду з наявним (UNIQUE invite_codes_code_key). */
const CODE_ATTEMPTS = 5;

export class InvitationService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').IUserRepository} deps.userRepository
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('./contentAuditLog.js').ContentAuditLog} deps.contentAuditLog
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** @param {string} courseId @param {import('../../ports/index.js').PageRequest} page */
  async listInviteCodes(courseId, page) {
    const result = await this.deps.courseRepository.listInviteCodes(courseId, page);
    return toPage({ ...result, items: result.items.map(toInviteCode) }, page);
  }

  /**
   * SRS-FUN-04: student — 7 днів за замовчуванням, не більше 30, багаторазовий;
   * co_instructor — 2 дні за замовчуванням, не більше 2, одноразовий.
   * @param {string} userId @param {string} courseId
   * @param {{ role: 'student' | 'co_instructor', expiresInDays?: number }} input
   */
  async createInviteCode(userId, courseId, { role, expiresInDays }) {
    const now = new Date();
    const expiresAt = inviteExpiry(role, expiresInDays, now);
    return this.deps.transactionManager.run(async () => {
      for (let i = 0; i < CODE_ATTEMPTS; i++) {
        const row = await this.deps.courseRepository.insertInviteCode({
          courseId,
          code: generateInviteCode(),
          role,
          expiresAt,
          createdAt: now,
          createdBy: userId,
        });
        if (!row) continue;
        await this.deps.contentAuditLog.record({
          actorId: userId,
          action: 'create',
          entity: 'invite_code',
          entityId: row.id,
          meta: { courseId, role },
        });
        return toInviteCode(row);
      }
      throw new Error('invite code space exhausted');
    });
  }

  /**
   * revoked_at встановлюється один раз; запис зберігається. Коду в курсі немає → 404.
   * @param {string} userId @param {string} courseId @param {string} inviteCodeId
   */
  async revokeInviteCode(userId, courseId, inviteCodeId) {
    await this.deps.transactionManager.run(async () => {
      if (!(await this.deps.courseRepository.revokeInviteCode(courseId, inviteCodeId)))
        throw new DomainError('not-found');
      await this.deps.contentAuditLog.record({
        actorId: userId,
        action: 'revoke',
        entity: 'invite_code',
        entityId: inviteCodeId,
        meta: { courseId },
      });
    });
  }

  /**
   * SRS-FUN-05: код існує, не відкликаний, чинний, курс не видалено — інакше 422 без
   * розрізнення причини; наявне членство → 409 already-member (код не витрачається).
   * @param {string} userId @param {string} code
   */
  async joinCourse(userId, code) {
    return this.deps.transactionManager.run(async () => {
      const repo = this.deps.courseRepository;
      // Порядок блокувань «курс → код → користувач», як у змінах курсу (BR-09, BR-10).
      const courseId = await repo.courseIdByInviteCode(code);
      if (!courseId || !(await repo.lock(courseId))) throw new DomainError('invite-code-invalid');
      const invite = await repo.findInviteCodeForUpdate(code);
      if (!invite || !isInviteUsable(invite, new Date()))
        throw new DomainError('invite-code-invalid');
      if (!(await this.deps.userRepository.lockActive(userId, 'share')))
        throw new DomainError('unauthorized');
      if (await repo.memberRole(invite.course_id, userId)) throw new DomainError('already-member');
      const joinedAt = await repo.addMember({
        courseId: invite.course_id,
        userId,
        role: invite.role,
      });
      if (invite.role === 'co_instructor') await repo.markInviteCodeUsed(invite.id, userId);
      await this.deps.contentAuditLog.record({
        actorId: userId,
        action: 'create',
        entity: 'member',
        entityId: userId,
        meta: { courseId: invite.course_id, role: invite.role, inviteCodeId: invite.id },
      });
      return {
        courseId: invite.course_id,
        courseTitle: invite.course_title,
        role: invite.role,
        joinedAt: joinedAt.toISOString(),
      };
    });
  }
}
