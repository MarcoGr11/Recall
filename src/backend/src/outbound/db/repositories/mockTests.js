// PgMockTestRepository: mock_tests (§2.7) — публікація пробного тесту за зразком заходу,
// пул approved питань «тема × тип» (SRS-FUN-35), результати групи одним запитом (SRS-FUN-70).
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IMockTestRepository} IMockTestRepository */

/** @param {{ page: number, limit: number }} p */
const offset = (p) => (p.page - 1) * p.limit;

/** @implements {IMockTestRepository} */
export class PgMockTestRepository extends PgRepository {
  /** Пробні тести невидаленого курсу з даними заходу і сумою структури. @param {string} courseId */
  #mockTests(courseId) {
    return this.tx
      .executor()
      .selectFrom('mock_tests as m')
      .innerJoin('control_events as e', 'e.id', 'm.control_event_id')
      .innerJoin('courses as c', 'c.id', 'e.course_id')
      .innerJoin('source_tests as s', 's.id', 'm.source_test_id')
      .select([
        'm.id',
        'm.control_event_id',
        'm.source_test_id',
        'e.type as event_type',
        'e.title as event_title',
        sql`to_char(e.event_date, 'YYYY-MM-DD')`.as('event_date'),
        's.time_limit_minutes',
        sql`(SELECT sum(question_count)::int FROM source_test_structure
             WHERE source_test_id = s.id)`.as('question_count'),
        'm.published_at',
      ])
      .where('e.course_id', '=', courseId)
      .where('c.deleted_at', 'is', null);
  }

  /** @type {IMockTestRepository['findByEvent']} */
  findByEvent(courseId, controlEventId) {
    return /** @type {any} */ (
      this.#mockTests(courseId).where('m.control_event_id', '=', controlEventId).executeTakeFirst()
    );
  }

  /** @type {IMockTestRepository['list']} */
  async list(courseId, page) {
    const [items, count] = await Promise.all([
      this.#mockTests(courseId)
        .orderBy('e.event_date')
        .orderBy('m.id')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      this.#mockTests(courseId)
        .clearSelect()
        .select((eb) => eb.fn.countAll().as('n'))
        .executeTakeFirstOrThrow(),
    ]);
    return { items: /** @type {any} */ (items), total: Number(count.n) };
  }

  /** @type {IMockTestRepository['upsert']} */
  async upsert({ controlEventId, sourceTestId, publishedBy }) {
    const { created } = await this.tx
      .executor()
      .insertInto('mock_tests')
      .values({
        control_event_id: controlEventId,
        source_test_id: sourceTestId,
        published_by: publishedBy,
      })
      .onConflict((oc) =>
        oc.constraint('mock_tests_control_event_key').doUpdateSet({
          source_test_id: sourceTestId,
          published_by: publishedBy,
          published_at: sql`now()`,
        }),
      )
      .returning(sql`xmax = 0`.as('created'))
      .executeTakeFirstOrThrow();
    return Boolean(created);
  }

  /** @type {IMockTestRepository['hasAttempts']} */
  async hasAttempts(controlEventId) {
    const row = await this.tx
      .executor()
      .selectFrom('attempts')
      .select('id')
      .where('control_event_id', '=', controlEventId)
      .limit(1)
      .executeTakeFirst();
    return Boolean(row);
  }

  /** @type {IMockTestRepository['delete']} */
  async delete(controlEventId) {
    await this.tx
      .executor()
      .deleteFrom('mock_tests')
      .where('control_event_id', '=', controlEventId)
      .execute();
  }

  /** @type {IMockTestRepository['approvedPool']} */
  async approvedPool(sourceTestId) {
    const rows = await this.tx
      .executor()
      .selectFrom('questions as q')
      .innerJoin('topics as t', 't.id', 'q.topic_id')
      .select(['q.topic_id', 'q.type', (eb) => eb.fn.countAll().as('n')])
      .where('q.source_test_id', '=', sourceTestId)
      .where('q.status', '=', 'approved')
      .where('t.archived_at', 'is', null)
      .groupBy(['q.topic_id', 'q.type'])
      .execute();
    return rows.map((r) => ({ topic_id: r.topic_id, type: r.type, n: Number(r.n) }));
  }

  /**
   * Сторінка студентів × їхні спроби finished і expired: частка — correctCount / totalQuestions
   * збереженого результату; остання спроба — за started_at.
   * @type {IMockTestRepository['results']}
   */
  async results(courseId, controlEventId, { page, limit }) {
    const { rows } = await sql`
      WITH st AS (
        SELECT u.id, u.display_name, u.email
        FROM course_members m JOIN users u ON u.id = m.user_id
        WHERE m.course_id = ${courseId} AND m.role = 'student'
        ORDER BY u.display_name, u.id
        LIMIT ${limit} OFFSET ${(page - 1) * limit}
      ), att AS (
        SELECT a.user_id, a.exit_count, a.result,
               (a.result->>'correctCount')::numeric / (a.result->>'totalQuestions')::numeric AS score,
               row_number() OVER (PARTITION BY a.user_id ORDER BY a.started_at DESC, a.id DESC) AS rn
        FROM attempts a
        WHERE a.control_event_id = ${controlEventId} AND a.mode = 'mock_test'
          AND a.status IN ('finished', 'expired') AND a.user_id IN (SELECT id FROM st)
      )
      SELECT (SELECT count(*)::int FROM course_members
              WHERE course_id = ${courseId} AND role = 'student') AS total,
             st.id AS user_id, st.display_name, st.email,
             count(att.user_id)::int AS attempts,
             max(att.score)::float AS best_score,
             max(att.score) FILTER (WHERE att.rn = 1)::float AS last_score,
             max(att.exit_count) FILTER (WHERE att.rn = 1) AS last_exit_count,
             (array_agg(att.result->'topics') FILTER (WHERE att.rn = 1))[1] AS last_topics
      FROM st LEFT JOIN att ON att.user_id = st.id
      GROUP BY st.id, st.display_name, st.email
      ORDER BY st.display_name, st.id`.execute(this.tx.executor());
    const total = /** @type {any} */ (rows[0])?.total ?? (await this.#students(courseId));
    return { total, items: /** @type {any} */ (rows) };
  }

  /** Кількість студентів, коли сторінка порожня. @param {string} courseId */
  async #students(courseId) {
    const r = await this.tx
      .executor()
      .selectFrom('course_members')
      .select((eb) => eb.fn.countAll().as('n'))
      .where('course_id', '=', courseId)
      .where('role', '=', 'student')
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }
}
