// AccessPolicyService (табл. 2.11): єдина точка визначення role_in_course для CourseRoleGuard
// і ProgressGateway (SRS-NFR-SEC-05).
import { DomainError } from '../../errors/index.js';

export class AccessPolicyService {
  /** @param {{ courseRepository: import('../../ports/index.js').ICourseRepository }} deps */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * Курсу немає або його видалено → 404 not-found (SRS-FUN-66); користувач не учасник → null
   * (CourseRoleGuard відповідає 403, SRS-NFR-SEC-05).
   * @param {string} userId @param {string} courseId
   * @returns {Promise<import('../../ports/index.js').CourseRole | null>}
   */
  async roleInCourse(userId, courseId) {
    const access = await this.deps.courseRepository.access(courseId, userId);
    if (!access) throw new DomainError('not-found');
    return access.role;
  }
}
