// PgCourseRepository: courses, course_members, invite_codes, topics (§2.7). Видалені курси
// (deleted_at) не повертаються жодним читанням (SRS-FUN-66).
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').ICourseRepository} ICourseRepository */

const INVITE_FIELDS = /** @type {const} */ ([
  'id',
  'course_id',
  'code',
  'role',
  'expires_at',
  'revoked_at',
  'used_at',
  'created_at',
]);

/** @param {{ page: number, limit: number }} p */
const offset = (p) => (p.page - 1) * p.limit;

/** @implements {ICourseRepository} */
export class PgCourseRepository extends PgRepository {
  /** @type {ICourseRepository['access']} */
  async access(courseId, userId) {
    const row = await this.tx
      .executor()
      .selectFrom('courses as c')
      .leftJoin('course_members as m', (j) =>
        j.onRef('m.course_id', '=', 'c.id').on('m.user_id', '=', userId),
      )
      .select('m.role')
      .where('c.id', '=', courseId)
      .where('c.deleted_at', 'is', null)
      .executeTakeFirst();
    return row && { role: row.role ?? null };
  }

  /** @type {ICourseRepository['lock']} */
  lock(courseId) {
    return this.tx
      .executor()
      .selectFrom('courses')
      .select(['id', 'title'])
      .where('id', '=', courseId)
      .where('deleted_at', 'is', null)
      .forUpdate()
      .executeTakeFirst();
  }

  /** @type {ICourseRepository['insert']} */
  async insert({ title, createdBy, topics }) {
    const db = this.tx.executor();
    const course = await db
      .insertInto('courses')
      .values({ title, created_by: createdBy })
      .returning(['id', 'created_at'])
      .executeTakeFirstOrThrow();
    if (topics.length)
      await db
        .insertInto('topics')
        .values(topics.map((t, i) => ({ course_id: course.id, title: t, position: i + 1 })))
        .execute();
    return course;
  }

  /** Курси учасника з кількістю і найпізнішою датою заходів (SRS-FUN-58). */
  #myCourses() {
    return this.tx
      .executor()
      .selectFrom('course_members as m')
      .innerJoin('courses as c', 'c.id', 'm.course_id')
      .where('c.deleted_at', 'is', null)
      .select((eb) => [
        'c.id',
        'c.title',
        'm.role',
        'c.created_at',
        eb
          .selectFrom('control_events as e')
          .whereRef('e.course_id', '=', 'c.id')
          .select((e) => e.fn.countAll().as('n'))
          .as('event_count'),
        eb
          .selectFrom('control_events as e')
          .whereRef('e.course_id', '=', 'c.id')
          .select((e) => e.fn.max('e.event_date').as('d'))
          .as('last_event_date'),
      ]);
  }

  /** @param {any} r @returns {import('../../../core/ports/index.js').MyCourseRow} */
  static #course(r) {
    return { ...r, event_count: Number(r.event_count) };
  }

  /** @type {ICourseRepository['findForUser']} */
  async findForUser(courseId, userId) {
    const row = await this.#myCourses()
      .where('m.user_id', '=', userId)
      .where('c.id', '=', courseId)
      .executeTakeFirst();
    return row && PgCourseRepository.#course(row);
  }

  /** @type {ICourseRepository['listForUser']} */
  async listForUser(userId, page) {
    const db = this.tx.executor();
    const [rows, count] = await Promise.all([
      this.#myCourses()
        .where('m.user_id', '=', userId)
        .orderBy('c.created_at', 'desc')
        .orderBy('c.id')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      db
        .selectFrom('course_members as m')
        .innerJoin('courses as c', 'c.id', 'm.course_id')
        .where('m.user_id', '=', userId)
        .where('c.deleted_at', 'is', null)
        .select((eb) => eb.fn.countAll().as('n'))
        .executeTakeFirstOrThrow(),
    ]);
    return { items: rows.map((r) => PgCourseRepository.#course(r)), total: Number(count.n) };
  }

  /** @type {ICourseRepository['updateTitle']} */
  async updateTitle(courseId, title) {
    await this.tx
      .executor()
      .updateTable('courses')
      .set({ title, updated_at: new Date() })
      .where('id', '=', courseId)
      .execute();
  }

  /** @type {ICourseRepository['softDelete']} */
  async softDelete(courseId) {
    await this.tx
      .executor()
      .updateTable('courses')
      .set({ deleted_at: new Date(), updated_at: new Date() })
      .where('id', '=', courseId)
      .execute();
  }

  /** @type {ICourseRepository['listMembers']} */
  async listMembers(courseId, page) {
    const base = this.tx
      .executor()
      .selectFrom('course_members as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .where('m.course_id', '=', courseId)
      .where('u.deleted_at', 'is', null);
    const [items, count] = await Promise.all([
      base
        .select(['m.user_id', 'u.display_name', 'u.email', 'm.role', 'm.joined_at'])
        .orderBy('m.joined_at')
        .orderBy('m.user_id')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow(),
    ]);
    return { items, total: Number(count.n) };
  }

  /** @type {ICourseRepository['memberRole']} */
  async memberRole(courseId, userId) {
    const row = await this.tx
      .executor()
      .selectFrom('course_members')
      .select('role')
      .where('course_id', '=', courseId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return row?.role;
  }

  /** @type {ICourseRepository['addMember']} */
  async addMember({ courseId, userId, role }) {
    const row = await this.tx
      .executor()
      .insertInto('course_members')
      .values({ course_id: courseId, user_id: userId, role })
      .returning('joined_at')
      .executeTakeFirstOrThrow();
    return row.joined_at;
  }

  /** @type {ICourseRepository['removeMember']} */
  async removeMember(courseId, userId) {
    await this.tx
      .executor()
      .deleteFrom('course_members')
      .where('course_id', '=', courseId)
      .where('user_id', '=', userId)
      .execute();
  }

  /** @type {ICourseRepository['setRole']} */
  async setRole(courseId, userId, role) {
    await this.tx
      .executor()
      .updateTable('course_members')
      .set({ role })
      .where('course_id', '=', courseId)
      .where('user_id', '=', userId)
      .execute();
  }

  /** @type {ICourseRepository['listInviteCodes']} */
  async listInviteCodes(courseId, page) {
    const base = this.tx.executor().selectFrom('invite_codes').where('course_id', '=', courseId);
    const [items, count] = await Promise.all([
      base
        .select(INVITE_FIELDS)
        .orderBy('created_at', 'desc')
        .orderBy('id')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow(),
    ]);
    return { items, total: Number(count.n) };
  }

  /** @type {ICourseRepository['insertInviteCode']} */
  insertInviteCode({ courseId, code, role, expiresAt, createdAt, createdBy }) {
    return this.tx
      .executor()
      .insertInto('invite_codes')
      .values({
        course_id: courseId,
        code,
        role,
        expires_at: expiresAt,
        created_at: createdAt,
        created_by: createdBy,
      })
      .onConflict((oc) => oc.column('code').doNothing())
      .returning(INVITE_FIELDS)
      .executeTakeFirst();
  }

  /** @type {ICourseRepository['revokeInviteCode']} */
  async revokeInviteCode(courseId, inviteCodeId) {
    const row = await this.tx
      .executor()
      .updateTable('invite_codes')
      .set((eb) => ({ revoked_at: eb.fn.coalesce('revoked_at', eb.val(new Date())) }))
      .where('id', '=', inviteCodeId)
      .where('course_id', '=', courseId)
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  /** @type {ICourseRepository['revokeAllInviteCodes']} */
  async revokeAllInviteCodes(courseId) {
    await this.tx
      .executor()
      .updateTable('invite_codes')
      .set({ revoked_at: new Date() })
      .where('course_id', '=', courseId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  /** @type {ICourseRepository['findInviteCodeForUpdate']} */
  findInviteCodeForUpdate(code) {
    return this.tx
      .executor()
      .selectFrom('invite_codes as i')
      .innerJoin('courses as c', 'c.id', 'i.course_id')
      .select([
        ...INVITE_FIELDS.map((f) => /** @type {const} */ (`i.${f}`)),
        'c.title as course_title',
      ])
      .where('i.code', '=', code)
      .where('c.deleted_at', 'is', null)
      .forUpdate('i')
      .executeTakeFirst();
  }

  /** @type {ICourseRepository['markInviteCodeUsed']} */
  async markInviteCodeUsed(inviteCodeId, userId) {
    await this.tx
      .executor()
      .updateTable('invite_codes')
      .set({ used_at: new Date(), used_by: userId })
      .where('id', '=', inviteCodeId)
      .execute();
  }
}
