// Модуль courses (табл. 2.2): CourseService, InvitationService, AccessPolicyService,
// ContentAuditLog.
import { NotImplementedError } from '../../errors/index.js';

/** @typedef {'owner' | 'co_instructor' | 'student'} CourseRole */

/** Єдина точка визначення role_in_course для CourseRoleGuard і ProgressGateway (SRS-NFR-SEC-05). */
export class AccessPolicyService {
  /** @param {{ courseRepository: import('../../ports/index.js').ICourseRepository }} deps */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * @param {string} _userId
   * @param {string} _courseId
   * @returns {Promise<CourseRole | null>} null — користувач не є учасником невидаленого курсу
   */
  async roleInCourse(_userId, _courseId) {
    throw new NotImplementedError('AccessPolicyService.roleInCourse');
  }
}

/** Журнал дій з контентом (SRS-FUN-12). */
export class ContentAuditLog {
  /** @param {{ auditLogRepository: import('../../ports/index.js').IAuditLogRepository }} deps */
  constructor(deps) {
    this.deps = deps;
  }
}

/** Курси, теми, контрольні заходи, матеріали і зразки; перевірка PDF (SRS-FUN-51). */
export class CourseService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').IFileStorage} deps.fileStorage
   * @param {import('../../ports/index.js').IPdfTextExtractor} deps.pdfTextExtractor
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {ContentAuditLog} deps.contentAuditLog
   */
  constructor(deps) {
    this.deps = deps;
  }
}

/** Коди запрошення; одноразовість коду co_instructor (SRS-FUN-04, SRS-FUN-05). */
export class InvitationService {
  /** @param {{ courseRepository: import('../../ports/index.js').ICourseRepository }} deps */
  constructor(deps) {
    this.deps = deps;
  }
}
