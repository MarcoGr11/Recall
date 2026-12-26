// CourseService (табл. 2.11): курси і склад курсу — створення, читання, зміна назви, видалення
// (SRS-FUN-66), учасники (SRS-FUN-76), виключення і вихід (SRS-FUN-67, SRS-FUN-69), передача
// власності (SRS-FUN-65); теми з архівацією і контрольні заходи (SRS-FUN-07, SRS-FUN-08,
// SRS-FUN-64); лекційні матеріали PDF (SRS-FUN-09, SRS-FUN-51); зразки тестів зі структурою
// (SRS-FUN-10, SRS-FUN-34).
import { DomainError } from '../../errors/index.js';
import {
  kyivToday,
  MAX_TOPICS,
  PDF_LIMITS,
  placeTopic,
  toControlEvent,
  toCourse,
  toLectureMaterial,
  toMember,
  toPage,
  toSourceTest,
  toTopic,
} from './rules.js';

/** @typedef {import('../../ports/index.js').PageRequest} PageRequest */

/** Строк зберігання видаленого курсу (рішення 11.12.2026) і межа одного запуску очищення. */
const COURSE_RETENTION_DAYS = 30;
const PURGE_COURSES_PER_RUN = 50;

export class CourseService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').ICoursePurgeRepository} deps.coursePurgeRepository
   * @param {import('../../ports/index.js').IUserRepository} deps.userRepository
   * @param {import('../../ports/index.js').ILogger} deps.logger
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('./contentAuditLog.js').ContentAuditLog} deps.contentAuditLog
   * @param {import('../../ports/index.js').ICourseRooms} [deps.courseRooms]
   * @param {import('../../ports/index.js').IFileStorage} deps.fileStorage
   * @param {import('../../ports/index.js').IPdfTextExtractor} deps.pdfTextExtractor
   * @param {(userId: string, password: string) => Promise<void>} [deps.reauthenticate]
   *   повторна автентифікація паролем (identity), 403 reauthentication-failed
   * @param {(f: { courseId: string, userId?: string }) => Promise<void>} deps.expireAttempts
   * @param {(courseId: string) => Promise<number>} [deps.cancelGeneration] задачі генерації в черзі → dead
   *   незавершені спроби курсу → expired з результатом без оновлення ReviewState (testing, §2.8.1)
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
      // Паралельне видалення облікового запису: курс без дієздатного власника (BR-10).
      if (!(await this.deps.userRepository.lockActive(userId, 'share')))
        throw new DomainError('unauthorized');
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
   * SRS-FUN-66: deleted_at, незавершені спроби → expired, коди відкликано, задачі генерації в
   * черзі → dead — в одній транзакції;
   * після COMMIT з'єднання залишають кімнату курсу.
   * @param {string} userId @param {string} courseId
   */
  async deleteCourse(userId, courseId) {
    await this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      await this.deps.courseRepository.softDelete(courseId);
      await this.deps.courseRepository.revokeAllInviteCodes(courseId);
      await this.deps.expireAttempts({ courseId });
      await this.deps.cancelGeneration?.(courseId);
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
      // Новий власник не видаляє обліковий запис паралельно (BR-10): FOR SHARE до перевірки ролі.
      if (
        !(await this.deps.userRepository.lockActive(newOwnerId, 'share')) ||
        (await repo.memberRole(courseId, newOwnerId)) !== 'co_instructor'
      )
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

  // ---------- теми (SRS-FUN-07, SRS-FUN-64) ----------

  /** @param {string} courseId @param {boolean} includeArchived */
  async listTopics(courseId, includeArchived) {
    const rows = await this.deps.courseRepository.listTopics(courseId, includeArchived);
    return { items: rows.map(toTopic) };
  }

  /**
   * Тема на позиції position зі зсувом наступних; без position — у кінець; понад 500 тем → 400.
   * @param {string} userId @param {string} courseId @param {{ title: string, position?: number }} input
   */
  async createTopic(userId, courseId, { title, position }) {
    return this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      const repo = this.deps.courseRepository;
      const ids = (await repo.listTopics(courseId, true)).map((t) => t.id);
      if (ids.length >= MAX_TOPICS)
        throw new DomainError('validation-error', {
          errors: [{ pointer: '/title', detail: `Курс містить не більше ${MAX_TOPICS} тем` }],
        });
      const topic = await repo.insertTopic({ courseId, title, position: ids.length + 1 });
      const order = placeTopic([...ids, topic.id], topic.id, position);
      if (order.at(-1) !== topic.id) await repo.reorderTopics(courseId, order);
      await this.#audit(userId, 'create', 'topic', topic.id, { courseId });
      return toTopic({ ...topic, position: order.indexOf(topic.id) + 1 });
    });
  }

  /**
   * Назва, позиція (зсув сусідніх тем) і архівація: archived true → archived_at, false → NULL.
   * Тема іншого курсу → 404.
   * @param {string} userId @param {string} courseId @param {string} topicId
   * @param {{ title?: string, position?: number, archived?: boolean }} input
   */
  async updateTopic(userId, courseId, topicId, { title, position, archived }) {
    return this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      const repo = this.deps.courseRepository;
      const topics = await repo.listTopics(courseId, true);
      const current = topics.find((t) => t.id === topicId);
      if (!current) throw new DomainError('not-found');
      if (position !== undefined && position !== current.position)
        await repo.reorderTopics(
          courseId,
          placeTopic(
            topics.map((t) => t.id),
            topicId,
            position,
          ),
        );
      const topic =
        title !== undefined || archived !== undefined
          ? await repo.updateTopic(topicId, { title, archived })
          : (await repo.findTopics(courseId, [topicId]))[0];
      const wasArchived = current.archived_at !== null;
      if (title !== undefined || position !== undefined)
        await this.#audit(userId, 'update', 'topic', topicId, { courseId });
      if (archived !== undefined && archived !== wasArchived)
        await this.#audit(userId, archived ? 'archive' : 'unarchive', 'topic', topicId, {
          courseId,
        });
      return toTopic(topic);
    });
  }

  // ---------- контрольні заходи (SRS-FUN-08, SRS-FUN-64) ----------

  /** @param {string} courseId @param {PageRequest} page */
  async listControlEvents(courseId, page) {
    const result = await this.deps.courseRepository.listControlEvents(courseId, page);
    return toPage({ ...result, items: result.items.map(toControlEvent) }, page);
  }

  /**
   * Теми заходу — лише неархівні теми цього курсу, інакше 422 invalid-reference.
   * @param {string} userId @param {string} courseId
   * @param {{ type: import('../../ports/index.js').ControlEventType, title: string,
   *   eventDate: string, topicIds: string[] }} input
   */
  async createControlEvent(userId, courseId, { topicIds, ...event }) {
    return this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      await this.#assertEventTopics(courseId, topicIds, []);
      const repo = this.deps.courseRepository;
      const id = await repo.insertControlEvent({ courseId, ...event });
      await repo.setControlEventTopics(courseId, id, topicIds);
      await this.#audit(userId, 'create', 'control_event', id, { courseId });
      return this.#controlEvent(courseId, id);
    });
  }

  /**
   * Архівна тема, вже прив'язана до заходу, може лишитися в переліку; нову архівну додати не можна.
   * @param {string} userId @param {string} courseId @param {string} eventId
   * @param {{ type?: import('../../ports/index.js').ControlEventType, title?: string,
   *   eventDate?: string, topicIds?: string[] }} input
   */
  async updateControlEvent(userId, courseId, eventId, { topicIds, ...event }) {
    return this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      const repo = this.deps.courseRepository;
      const current = await repo.findControlEvent(courseId, eventId);
      if (!current) throw new DomainError('not-found');
      if (topicIds) {
        await this.#assertEventTopics(courseId, topicIds, current.topic_ids);
        await repo.setControlEventTopics(courseId, eventId, topicIds);
      }
      if (Object.keys(event).length) await repo.updateControlEvent(eventId, event);
      await this.#audit(userId, 'update', 'control_event', eventId, { courseId });
      return this.#controlEvent(courseId, eventId);
    });
  }

  /**
   * Лише без зразків тестів, пробного тесту і спроб, інакше 409 has-dependencies (SRS-FUN-64).
   * @param {string} userId @param {string} courseId @param {string} eventId
   */
  async deleteControlEvent(userId, courseId, eventId) {
    await this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      const repo = this.deps.courseRepository;
      if (!(await repo.findControlEvent(courseId, eventId))) throw new DomainError('not-found');
      if (await repo.controlEventHasDependencies(eventId))
        throw new DomainError('has-dependencies');
      await repo.deleteControlEvent(eventId);
      await this.#audit(userId, 'delete', 'control_event', eventId, { courseId });
    });
  }

  /**
   * DF-01, крок 4: тема курсу (інакше 404), не архівна (422 invalid-reference, рішення
   * 11.12.2026); текстовий шар у worker_threads (SRS-FUN-51); файл переноситься в сховище до
   * транзакції і видаляється при її відкаті; матеріал і журнал — в одній транзакції.
   * @param {string} userId @param {string} courseId @param {string} topicId
   * @param {{ path: string, originalName: string, size: number }} file
   */
  async uploadLectureMaterial(userId, courseId, topicId, file) {
    const [topic] = await this.deps.courseRepository.findTopics(courseId, [topicId]);
    if (!topic) throw new DomainError('not-found');
    if (topic.archived_at)
      throw new DomainError('invalid-reference', {
        errors: [{ pointer: '/topicId', detail: 'Тема архівна' }],
      });
    const pdf = await this.#readPdf(file.path);
    const { key, sha256 } = await this.deps.fileStorage.save(file.path);
    try {
      return await this.deps.transactionManager.run(async () => {
        await this.#lock(courseId);
        const m = await this.deps.courseRepository.insertLectureMaterial({
          courseId,
          topicId,
          storageKey: key,
          originalName: file.originalName,
          sizeBytes: file.size,
          pageCount: pdf.pageCount,
          textTokens: pdf.textTokens,
          contentSha256: sha256,
          uploadedBy: userId,
        });
        await this.#audit(userId, 'create', 'lecture_material', m.id, { courseId, topicId });
        return toLectureMaterial(m);
      });
    } catch (err) {
      await this.deps.fileStorage.remove(key).catch(() => {});
      throw err;
    }
  }

  /** Пошкоджений PDF або тайм-аут вилучення — текстовий шар недоступний (SRS-FUN-51). @param {string} path */
  async #readPdf(path) {
    const pdf = await this.deps.pdfTextExtractor.extract(path, PDF_LIMITS.pages).catch(() => null);
    if (pdf && pdf.pageCount > PDF_LIMITS.pages) throw new DomainError('pdf-too-long');
    const text = pdf?.text.trim() ?? '';
    if (!pdf || !text) throw new DomainError('pdf-no-text-layer');
    const textTokens = Math.ceil(text.length / 3);
    if (textTokens > PDF_LIMITS.tokens) throw new DomainError('pdf-too-long');
    return { pageCount: pdf.pageCount, textTokens };
  }

  /**
   * Зразок тесту контрольного заходу зі структурою «тема × тип → кількість» (SRS-FUN-10,
   * SRS-FUN-34): повторна пара або сума понад 100 → 400; тема іншого курсу → 404, архівна → 422.
   * Структура зберігається в одній транзакції зі зразком.
   * @param {string} userId @param {string} courseId @param {string} eventId
   * @param {{ path: string, originalName: string, size: number }} file
   * @param {{ timeLimitMinutes: number, structure: { topicId: string,
   *   questionType: import('../../ports/index.js').QuestionType, questionCount: number }[] }} input
   */
  async uploadSourceTest(userId, courseId, eventId, file, { timeLimitMinutes, structure }) {
    const repo = this.deps.courseRepository;
    const pairs = structure.map((x) => `${x.topicId}:${x.questionType}`);
    const dup = pairs.findIndex((p, i) => pairs.indexOf(p) !== i);
    if (dup >= 0)
      throw new DomainError('validation-error', {
        errors: [{ pointer: `/structure/${dup}`, detail: 'Пара «тема × тип» повторюється' }],
      });
    if (structure.reduce((n, x) => n + x.questionCount, 0) > 100)
      throw new DomainError('validation-error', {
        errors: [{ pointer: '/structure', detail: 'Сума питань структури — не більше 100' }],
      });
    if (!(await repo.findControlEvent(courseId, eventId))) throw new DomainError('not-found');
    const ids = [...new Set(structure.map((x) => x.topicId))];
    const topics = await repo.findTopics(courseId, ids);
    if (topics.length !== ids.length) throw new DomainError('not-found');
    const archived = structure.findIndex(
      (x) => topics.find((t) => t.id === x.topicId)?.archived_at,
    );
    if (archived >= 0)
      throw new DomainError('invalid-reference', {
        errors: [{ pointer: `/structure/${archived}/topicId`, detail: 'Тема архівна' }],
      });

    const pdf = await this.#readPdf(file.path);
    const { key, sha256 } = await this.deps.fileStorage.save(file.path);
    try {
      return await this.deps.transactionManager.run(async () => {
        await this.#lock(courseId);
        const t = await repo.insertSourceTest({
          courseId,
          controlEventId: eventId,
          storageKey: key,
          originalName: file.originalName,
          sizeBytes: file.size,
          pageCount: pdf.pageCount,
          textTokens: pdf.textTokens,
          contentSha256: sha256,
          timeLimitMinutes,
          uploadedBy: userId,
          structure,
        });
        await this.#audit(userId, 'upload', 'source_test', t.id, {
          courseId,
          controlEventId: eventId,
        });
        return toSourceTest(t);
      });
    } catch (err) {
      await this.deps.fileStorage.remove(key).catch(() => {});
      throw err;
    }
  }

  /** SRS-FUN-10. @param {string} courseId @param {PageRequest} page */
  async listSourceTests(courseId, page) {
    const r = await this.deps.courseRepository.listSourceTests(courseId, page);
    return toPage({ ...r, items: r.items.map(toSourceTest) }, page);
  }

  /** SRS-FUN-09. @param {string} courseId @param {PageRequest} page */
  async listLectureMaterials(courseId, page) {
    const r = await this.deps.courseRepository.listLectureMaterials(courseId, page);
    return toPage({ ...r, items: r.items.map(toLectureMaterial) }, page);
  }

  /**
   * Лише без задач генерації, інакше 409 has-dependencies (SRS-FUN-64); файл видаляється
   * після COMMIT.
   * @param {string} userId @param {string} courseId @param {string} materialId
   */
  async deleteLectureMaterial(userId, courseId, materialId) {
    const repo = this.deps.courseRepository;
    const m = await this.deps.transactionManager.run(async () => {
      await this.#lock(courseId);
      const row = await repo.findLectureMaterial(courseId, materialId);
      if (!row) throw new DomainError('not-found');
      if (await repo.lectureMaterialHasJobs(materialId)) throw new DomainError('has-dependencies');
      await repo.deleteLectureMaterial(materialId);
      await this.#audit(userId, 'delete', 'lecture_material', materialId, { courseId });
      return row;
    });
    await this.deps.fileStorage.remove(m.storage_key).catch(() => {});
  }

  /**
   * Щодобова задача maintenance (SRS-FUN-66, BR-12): файли, а потім рядки курсів, видалених понад
   * 30 днів тому. Файли — першими: після збою рядки лишаються, і наступний запуск повторює
   * очищення. Збій одного курсу не зупиняє інші.
   * @returns {Promise<number>} кількість очищених курсів
   */
  async purgeDeleted(now = new Date()) {
    const { coursePurgeRepository: repo, fileStorage, logger } = this.deps;
    const before = new Date(now.getTime() - COURSE_RETENTION_DAYS * 86_400_000);
    let purged = 0;
    for (const courseId of await repo.listDeletedBefore(before, PURGE_COURSES_PER_RUN)) {
      try {
        for (const key of await repo.storageKeys(courseId)) await fileStorage.remove(key);
        await repo.purge(courseId);
        purged += 1;
      } catch (err) {
        logger.error({ err, courseId }, 'deleted course purge failed, will be retried');
      }
    }
    return purged;
  }

  // ---------- внутрішні кроки ----------

  /**
   * Кожна тема належить курсу і не архівна (крім уже прив'язаних keep) → інакше 422.
   * @param {string} courseId @param {string[]} topicIds @param {string[]} keep
   */
  async #assertEventTopics(courseId, topicIds, keep) {
    const found = await this.deps.courseRepository.findTopics(courseId, topicIds);
    const usable = new Set(
      found.filter((t) => t.archived_at === null || keep.includes(t.id)).map((t) => t.id),
    );
    const errors = topicIds.flatMap((id, i) =>
      usable.has(id)
        ? []
        : [{ pointer: `/topicIds/${i}`, detail: 'Тема не належить курсу або архівна' }],
    );
    if (errors.length) throw new DomainError('invalid-reference', { errors });
  }

  /** @param {string} courseId @param {string} eventId */
  async #controlEvent(courseId, eventId) {
    const row = await this.deps.courseRepository.findControlEvent(courseId, eventId);
    if (!row) throw new DomainError('not-found');
    return toControlEvent(row);
  }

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
      await this.deps.expireAttempts({ courseId, userId: memberId });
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
