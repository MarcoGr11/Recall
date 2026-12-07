// CourseRoleGuard (табл. 2.11): UUID courseId (400) до звернення до БД; роль у курсі через
// AccessPolicyService; відсутня або недозволена роль → 403 (SRS-NFR-SEC-05).
import { DomainError } from '../../../core/errors/index.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param {import('../../../core/modules/courses/index.js').AccessPolicyService} accessPolicy
 * @param {string[]} roles
 * @returns {import('express').RequestHandler}
 */
export const courseRoleGuard = (accessPolicy, roles) => (req, _res, next) => {
  const { courseId } = req.params;
  if (!UUID_RE.test(String(courseId)))
    return next(
      new DomainError('validation-error', {
        errors: [{ pointer: '/params/courseId', detail: 'Очікується UUID' }],
      }),
    );
  accessPolicy.roleInCourse(/** @type {any} */ (req).user.id, String(courseId)).then((role) => {
    if (!role || !roles.includes(role)) return next(new DomainError('forbidden'));
    /** @type {any} */ (req).courseRole = role;
    next();
  }, next);
};
