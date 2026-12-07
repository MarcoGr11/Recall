// Декларації доступу маршрутів (§2.4 «Контроль доступу»): заборона за замовчуванням —
// маршрут без декларації не реєструється, і процес не стартує.

/** @typedef {'owner' | 'co_instructor' | 'student'} CourseRole */
/**
 * @typedef {{ kind: 'public' }
 *   | { kind: 'authenticated', serviceRoles: CourseRole[] }
 *   | { kind: 'course', roles: CourseRole[] }} Access
 */

/** Публічна операція (`security: []` у контракті). @type {Access} */
export const PUBLIC = Object.freeze({ kind: 'public' });

/**
 * Автентифікований користувач. serviceRoles — роль, яку перевіряє сервіс Core для
 * маршрутів без courseId у шляху (`/attempts/…`, `/me/daily-plan`; табл. 2.11).
 * @param {{ serviceRoles?: CourseRole[] }} [options]
 * @returns {Access}
 */
export const authenticated = ({ serviceRoles = [] } = {}) =>
  Object.freeze({ kind: 'authenticated', serviceRoles });

/**
 * Роль у курсі зі шляху перевіряє CourseRoleGuard.
 * @param {...CourseRole} roles
 * @returns {Access}
 */
export const requireCourseRole = (...roles) => Object.freeze({ kind: 'course', roles });
