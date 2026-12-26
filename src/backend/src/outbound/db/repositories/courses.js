// PgCourseRepository: courses, course_members, invite_codes, topics, control_events,
// control_event_topics, lecture_materials (§2.7). Видалені курси (deleted_at) не повертаються
// жодним читанням (SRS-FUN-66); теми, заходи і матеріали читаються лише в межах курсу зі шляху.
import { sql } from 'kysely';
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

const TOPIC_FIELDS = /** @type {const} */ (['id', 'title', 'position', 'archived_at']);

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
      .forNoKeyUpdate()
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

  /** @type {ICourseRepository['hasStudentCourse']} */
  async hasStudentCourse(userId) {
    const row = await this.tx
      .executor()
      .selectFrom('course_members as m')
      .innerJoin('courses as c', 'c.id', 'm.course_id')
      .select('m.course_id')
      .where('m.user_id', '=', userId)
      .where('m.role', '=', 'student')
      .where('c.deleted_at', 'is', null)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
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

  /** @type {ICourseRepository['courseIdByInviteCode']} */
  async courseIdByInviteCode(code) {
    const row = await this.tx
      .executor()
      .selectFrom('invite_codes')
      .select('course_id')
      .where('code', '=', code)
      .executeTakeFirst();
    return row?.course_id;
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

  // ---------- теми ----------

  /** @type {ICourseRepository['listTopics']} */
  listTopics(courseId, includeArchived) {
    let query = this.tx
      .executor()
      .selectFrom('topics')
      .select(TOPIC_FIELDS)
      .where('course_id', '=', courseId);
    if (!includeArchived) query = query.where('archived_at', 'is', null);
    return query.orderBy('position').execute();
  }

  /** @type {ICourseRepository['findTopics']} */
  async findTopics(courseId, ids) {
    if (!ids.length) return [];
    return this.tx
      .executor()
      .selectFrom('topics')
      .select(TOPIC_FIELDS)
      .where('course_id', '=', courseId)
      .where('id', 'in', ids)
      .execute();
  }

  /** @type {ICourseRepository['insertTopic']} */
  insertTopic({ courseId, title, position }) {
    return this.tx
      .executor()
      .insertInto('topics')
      .values({ course_id: courseId, title, position })
      .returning(TOPIC_FIELDS)
      .executeTakeFirstOrThrow();
  }

  /** @type {ICourseRepository['updateTopic']} */
  updateTopic(topicId, { title, archived }) {
    return this.tx
      .executor()
      .updateTable('topics')
      .set({
        ...(title !== undefined && { title }),
        ...(archived !== undefined && {
          archived_at: archived ? sql`COALESCE(archived_at, now())` : null,
        }),
        updated_at: new Date(),
      })
      .where('id', '=', topicId)
      .returning(TOPIC_FIELDS)
      .executeTakeFirstOrThrow();
  }

  /**
   * UNIQUE (course_id, position) перевіряється для кожного рядка: спершу позиції стають
   * від'ємними, потім отримують нові значення.
   * @type {ICourseRepository['reorderTopics']}
   */
  async reorderTopics(courseId, orderedIds) {
    const db = this.tx.executor();
    await db
      .updateTable('topics')
      .set({ position: sql`-position` })
      .where('course_id', '=', courseId)
      .execute();
    await sql`UPDATE topics t SET position = v.pos, updated_at = now()
      FROM unnest(${orderedIds}::uuid[]) WITH ORDINALITY AS v(id, pos)
      WHERE t.id = v.id AND t.course_id = ${courseId}`.execute(db);
  }

  // ---------- контрольні заходи ----------

  /** Заходи курсу з темами за їх position (M:N control_event_topics). @param {string} courseId */
  #events(courseId) {
    return this.tx
      .executor()
      .selectFrom('control_events as e')
      .where('e.course_id', '=', courseId)
      .select([
        'e.id',
        'e.type',
        'e.title',
        'e.event_date',
        /** @type {import('kysely').RawBuilder<string[]>} */ (
          sql`COALESCE((SELECT array_agg(ct.topic_id::text ORDER BY t.position)
            FROM control_event_topics ct JOIN topics t ON t.id = ct.topic_id
            WHERE ct.control_event_id = e.id), '{}')`
        ).as('topic_ids'),
      ]);
  }

  /** @type {ICourseRepository['listControlEvents']} */
  async listControlEvents(courseId, page) {
    const [items, count] = await Promise.all([
      this.#events(courseId)
        .orderBy('e.event_date')
        .orderBy('e.id')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      this.tx
        .executor()
        .selectFrom('control_events')
        .where('course_id', '=', courseId)
        .select((eb) => eb.fn.countAll().as('n'))
        .executeTakeFirstOrThrow(),
    ]);
    return { items, total: Number(count.n) };
  }

  /** @type {ICourseRepository['findControlEvent']} */
  findControlEvent(courseId, eventId) {
    return this.#events(courseId).where('e.id', '=', eventId).executeTakeFirst();
  }

  /** @type {ICourseRepository['insertControlEvent']} */
  async insertControlEvent({ courseId, type, title, eventDate }) {
    const row = await this.tx
      .executor()
      .insertInto('control_events')
      .values({ course_id: courseId, type, title, event_date: eventDate })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /** @type {ICourseRepository['updateControlEvent']} */
  async updateControlEvent(eventId, { type, title, eventDate }) {
    await this.tx
      .executor()
      .updateTable('control_events')
      .set({
        ...(type !== undefined && { type }),
        ...(title !== undefined && { title }),
        ...(eventDate !== undefined && { event_date: eventDate }),
        updated_at: new Date(),
      })
      .where('id', '=', eventId)
      .execute();
  }

  /** @type {ICourseRepository['setControlEventTopics']} */
  async setControlEventTopics(courseId, eventId, topicIds) {
    const db = this.tx.executor();
    await db.deleteFrom('control_event_topics').where('control_event_id', '=', eventId).execute();
    await db
      .insertInto('control_event_topics')
      .values(
        topicIds.map((topicId) => ({
          control_event_id: eventId,
          topic_id: topicId,
          course_id: courseId,
        })),
      )
      .execute();
  }

  /** @type {ICourseRepository['controlEventHasDependencies']} */
  async controlEventHasDependencies(eventId) {
    const { rows } = await sql`SELECT
      EXISTS (SELECT 1 FROM source_tests WHERE control_event_id = ${eventId})
      OR EXISTS (SELECT 1 FROM mock_tests WHERE control_event_id = ${eventId})
      OR EXISTS (SELECT 1 FROM attempts WHERE control_event_id = ${eventId}) AS has`.execute(
      this.tx.executor(),
    );
    return Boolean(/** @type {any} */ (rows[0]).has);
  }

  /** @type {ICourseRepository['deleteControlEvent']} */
  async deleteControlEvent(eventId) {
    await this.tx.executor().deleteFrom('control_events').where('id', '=', eventId).execute();
  }
  /** @param {string} courseId */
  #materials(courseId) {
    return this.tx
      .executor()
      .selectFrom('lecture_materials as m')
      .innerJoin('courses as c', 'c.id', 'm.course_id')
      .innerJoin('topics as t', 't.id', 'm.topic_id')
      .select([
        'm.id',
        'm.topic_id',
        't.archived_at as topic_archived_at',
        'm.storage_key',
        'm.original_name',
        'm.size_bytes',
        'm.page_count',
        'm.text_tokens',
        'm.content_sha256',
        'm.created_at',
      ])
      .where('m.course_id', '=', courseId)
      .where('c.deleted_at', 'is', null);
  }

  /** @type {ICourseRepository['insertLectureMaterial']} */
  async insertLectureMaterial(m) {
    const { id } = await this.tx
      .executor()
      .insertInto('lecture_materials')
      .values({
        course_id: m.courseId,
        topic_id: m.topicId,
        storage_key: m.storageKey,
        original_name: m.originalName,
        size_bytes: m.sizeBytes,
        page_count: m.pageCount,
        text_tokens: m.textTokens,
        content_sha256: m.contentSha256,
        uploaded_by: m.uploadedBy,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return /** @type {any} */ (await this.findLectureMaterial(m.courseId, id));
  }

  /** @type {ICourseRepository['listLectureMaterials']} */
  async listLectureMaterials(courseId, page) {
    const base = this.#materials(courseId);
    const [items, count] = await Promise.all([
      base
        .orderBy('m.created_at', 'desc')
        .orderBy('m.id', 'desc')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      base
        .clearSelect()
        .select((eb) => eb.fn.countAll().as('n'))
        .executeTakeFirstOrThrow(),
    ]);
    return { items: /** @type {any} */ (items), total: Number(count.n) };
  }

  /** @type {ICourseRepository['findLectureMaterial']} */
  findLectureMaterial(courseId, id) {
    return /** @type {any} */ (this.#materials(courseId).where('m.id', '=', id).executeTakeFirst());
  }

  /** @type {ICourseRepository['lectureMaterialHasJobs']} */
  async lectureMaterialHasJobs(id) {
    const row = await this.tx
      .executor()
      .selectFrom('generation_jobs')
      .select('id')
      .where('lecture_material_id', '=', id)
      .limit(1)
      .executeTakeFirst();
    return Boolean(row);
  }

  /** @type {ICourseRepository['deleteLectureMaterial']} */
  async deleteLectureMaterial(id) {
    await this.tx.executor().deleteFrom('lecture_materials').where('id', '=', id).execute();
  }
  /** Зразки невидаленого курсу зі структурою (назва теми — для промпту генерації). @param {string} courseId */
  #sourceTests(courseId) {
    return this.tx
      .executor()
      .selectFrom('source_tests as s')
      .innerJoin('courses as c', 'c.id', 's.course_id')
      .select([
        's.id',
        's.control_event_id',
        's.storage_key',
        's.page_count',
        's.text_tokens',
        's.content_sha256',
        's.time_limit_minutes',
        's.created_at',
        sql`(SELECT json_agg(json_build_object('topic_id', st.topic_id, 'title', t.title,
               'question_type', st.question_type, 'question_count', st.question_count)
               ORDER BY t.position, st.question_type)
             FROM source_test_structure st JOIN topics t ON t.id = st.topic_id
             WHERE st.source_test_id = s.id)`.as('structure'),
      ])
      .where('s.course_id', '=', courseId)
      .where('c.deleted_at', 'is', null);
  }

  /** @type {ICourseRepository['insertSourceTest']} */
  async insertSourceTest(t) {
    const db = this.tx.executor();
    const { id } = await db
      .insertInto('source_tests')
      .values({
        course_id: t.courseId,
        control_event_id: t.controlEventId,
        storage_key: t.storageKey,
        original_name: t.originalName,
        size_bytes: t.sizeBytes,
        page_count: t.pageCount,
        text_tokens: t.textTokens,
        content_sha256: t.contentSha256,
        time_limit_minutes: t.timeLimitMinutes,
        uploaded_by: t.uploadedBy,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('source_test_structure')
      .values(
        t.structure.map((x) => ({
          source_test_id: id,
          topic_id: x.topicId,
          question_type: x.questionType,
          question_count: x.questionCount,
        })),
      )
      .execute();
    return /** @type {any} */ (await this.findSourceTest(t.courseId, id));
  }

  /** @type {ICourseRepository['listSourceTests']} */
  async listSourceTests(courseId, page) {
    const [items, count] = await Promise.all([
      this.#sourceTests(courseId)
        .orderBy('s.created_at', 'desc')
        .orderBy('s.id', 'desc')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      this.#sourceTests(courseId)
        .clearSelect()
        .select((eb) => eb.fn.countAll().as('n'))
        .executeTakeFirstOrThrow(),
    ]);
    return { items: /** @type {any} */ (items), total: Number(count.n) };
  }

  /** @type {ICourseRepository['findSourceTest']} */
  findSourceTest(courseId, id) {
    return /** @type {any} */ (
      this.#sourceTests(courseId).where('s.id', '=', id).executeTakeFirst()
    );
  }
}
