// CourseService (табл. 2.11): курси і склад курсу — створення, читання, зміна назви, видалення
// (SRS-FUN-66), учасники (SRS-FUN-76), виключення і вихід (SRS-FUN-67, SRS-FUN-69), передача
// власності (SRS-FUN-65). Теми, заходи, матеріали і зразки — наступні зрізи.
import { DomainError } from '../../errors/index.js';
import { kyivToday, toCourse, toMember, toPage } from './rules.js';

/** @typedef {import('../../ports/index.js').PageRequest} PageRequest */

export class CourseService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('./contentAuditLog.js').ContentAuditLog} deps.contentAuditLog
   * @param {import('../../ports/index.js').ICourseRooms} [deps.courseRooms]
   * @param {(userId: string, password: string) => Promise<void>} [deps.reauthenticate]
   *   повторна автентифікація паролем (identity), 403 reauthentication-failed
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** SRS-FUN-03: курси, в яких користувач має роль. @param {string} userId @param {PageRequest} page */
  async listMyCourses(userId, page) {
    const result = await this.deps.courseRepository.listForUser(userId, page);
    const today = kyivToday(new Date());
    return toPage({ ...result, items: result.items.map((r) => toCourse(r, today)) }, page);
  }

  /**
   * SRS-FUN-03, SRS-FUN-07: курс з упорядкованими темами; автор отримує роль owner.
   * @param {string} userId @param {{ title: string, topics?: { title: string }[] }} input
   */
  async createCourse(userId, { title, topics = [] }) {
    return this.deps.transactionManager.run(async () => {
      const course = await this.deps.courseRepository.insert({
        title,
        createdBy: userId,
        topics: topics.map((t) => t.title),
      });
      await this.deps.courseRepository.addMember({ courseId: course.id, userId, role: 'owner' });
      await this.#audit(userId, 'create', 'course', course.id);
      return toCourse(
        { ...course, title, role: 'owner', event_count: 0, last_event_date: null },
        kyivToday(new Date()),
      );
    });
  }

  /** @param {string} userId @param {string} courseId */
  async getCourse(userId, courseId) {
    const row = await this.deps.courseRepository.findForUser(courseId, userId);
    if (!row) throw new DomainError('not-found');
    return toCourse(row, kyivToday(new Date()));
  }

  /** SRS-FUN-07. @param {string} userId @param {string} courseId @param {string} title */
  async updateCourse(userId, courseId, title) {
    await this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      await this.deps.courseRepository.updateTitle(courseId, title);
      await this.#audit(userId, 'update', 'course', courseId);
    });
    return this.getCourse(userId, courseId);
  }

  /**
   * SRS-FUN-66: deleted_at, незавершені спроби → expired, коди відкликано — в одній транзакції;
   * після COMMIT з'єднання залишають кімнату курсу.
   * @param {string} userId @param {string} courseId
   */
  async deleteCourse(userId, courseId) {
    await this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      await this.deps.courseRepository.softDelete(courseId);
      await this.deps.courseRepository.revokeAllInviteCodes(courseId);
      await this.deps.attemptRepository.expireInProgressForCourse({ courseId });
      await this.#audit(userId, 'delete', 'course', courseId);
    });
    this.deps.courseRooms?.closeCourse(courseId);
  }

  /**
   * SRS-FUN-65: пароль → 403 reauthentication-failed; новий owner — лише co_instructor
   * (інакше 422); один owner на курс зберігається в одній транзакції.
   * @param {string} userId @param {string} courseId
   * @param {{ newOwnerId: string, password: string }} input
   */
  async transferOwnership(userId, courseId, { newOwnerId, password }) {
    if (!this.deps.reauthenticate) throw new Error('reauthenticate is not configured');
    await this.deps.reauthenticate(userId, password);
    await this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      const repo = this.deps.courseRepository;
      // Роль owner могла змінитися паралельним запитом після CourseRoleGuard.
      if ((await repo.memberRole(courseId, userId)) !== 'owner') throw new DomainError('forbidden');
      if ((await repo.memberRole(courseId, newOwnerId)) !== 'co_instructor')
        throw new DomainError('transfer-target-invalid');
      // Спершу знімається роль owner: частковий унікальний індекс course_members_owner_key.
      await repo.setRole(courseId, userId, 'co_instructor');
      await repo.setRole(courseId, newOwnerId, 'owner');
      await this.#audit(userId, 'transfer_ownership', 'course', courseId, {
        fromUserId: userId,
        toUserId: newOwnerId,
      });
    });
  }

  /** SRS-FUN-76. @param {string} courseId @param {PageRequest} page */
  async listMembers(courseId, page) {
    const result = await this.deps.courseRepository.listMembers(courseId, page);
    return toPage({ ...result, items: result.items.map(toMember) }, page);
  }

  /**
   * SRS-FUN-67: учасника немає → 404; owner → 409 owner-cannot-be-removed.
   * @param {string} actorId @param {string} courseId @param {string} memberId
   */
  async removeMember(actorId, courseId, memberId) {
    await this.#endMembership(actorId, courseId, memberId, 'delete', 'owner-cannot-be-removed');
  }

  /**
   * SRS-FUN-69: вихід student або co_instructor з наслідками SRS-FUN-67; не учасник або курс
   * видалено → 404; owner → 409 owner-cannot-leave.
   * @param {string} userId @param {string} courseId
   */
  async leaveCourse(userId, courseId) {
    await this.#endMembership(userId, courseId, userId, 'leave', 'owner-cannot-leave');
  }

  // ---------- внутрішні кроки ----------

  /**
   * Членство видаляється, незавершені спроби учасника з питаннями курсу → expired; після COMMIT
   * з'єднання учасника залишають кімнату курсу.
   * @param {string} actorId @param {string} courseId @param {string} memberId
   * @param {'delete' | 'leave'} action @param {'owner-cannot-be-removed' | 'owner-cannot-leave'} ownerError
   */
  async #endMembership(actorId, courseId, memberId, action, ownerError) {
    await this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      const repo = this.deps.courseRepository;
      const role = await repo.memberRole(courseId, memberId);
      if (!role) throw new DomainError('not-found');
      if (role === 'owner') throw new DomainError(ownerError);
      await repo.removeMember(courseId, memberId);
      await this.deps.attemptRepository.expireInProgressForCourse({ courseId, userId: memberId });
      await this.#audit(actorId, action, 'member', memberId, { courseId, role });
    });
    this.deps.courseRooms?.removeUser(courseId, memberId);
  }

  /** Невидалений курс під блокуванням; інакше 404. @param {string} courseId */
  async #lock(courseId) {
    const course = await this.deps.courseRepository.lock(courseId);
    if (!course) throw new DomainError('not-found');
    return course;
  }

  /**
   * @param {string} actorId
   * @param {import('./contentAuditLog.js').AuditEntry['action']} action
   * @param {import('./contentAuditLog.js').AuditEntry['entity']} entity
   * @param {string} entityId @param {Record<string, unknown>} [meta]
   */
  #audit(actorId, action, entity, entityId, meta) {
    return this.deps.contentAuditLog.record({ actorId, action, entity, entityId, meta });
  }
}
