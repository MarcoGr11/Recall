// PgGenerationJobRepository: generation_jobs (§2.7) — постановка з ідемпотентністю за
// idempotency_key, облік вартості (SRS-NFR-COST-01), стан задачі для worker-процесу (§2.8.3).
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IGenerationJobRepository} IGenerationJobRepository */

/** Ключ pg_advisory_xact_lock бюджету генерації (одна глобальна черга постановок). */
const BUDGET_LOCK = 7_356_001;

const FIELDS = /** @type {const} */ ([
  'j.id',
  'j.course_id',
  'j.type',
  'j.status',
  'j.generation_no',
  'j.question_count',
  'j.batch_no',
  'j.attempts_made',
  'j.error',
  'j.drafts_count',
  'j.requested_by',
  'j.idempotency_key',
  'j.created_at',
  'j.started_at',
  'j.finished_at',
]);

/** @param {{ page: number, limit: number }} p */
const offset = (p) => (p.page - 1) * p.limit;

/** @implements {IGenerationJobRepository} */
export class PgGenerationJobRepository extends PgRepository {
  #jobs() {
    return this.tx.executor().selectFrom('generation_jobs as j');
  }

  /** Задачі невидаленого курсу. @param {string} courseId */
  #courseJobs(courseId) {
    return this.#jobs()
      .innerJoin('courses as c', 'c.id', 'j.course_id')
      .where('j.course_id', '=', courseId)
      .where('c.deleted_at', 'is', null);
  }

  /** @type {IGenerationJobRepository['lockBudget']} */
  async lockBudget() {
    await sql`SELECT pg_advisory_xact_lock(${BUDGET_LOCK})`.execute(this.tx.executor());
  }

  /** @type {IGenerationJobRepository['budgetUsage']} */
  async budgetUsage(courseId, since) {
    const { rows } = await sql`
      SELECT
        COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= ${since}), 0) AS daily_cost,
        COUNT(*) FILTER (WHERE status IN ('queued', 'processing', 'failed')) AS daily_active,
        COALESCE(SUM(cost_usd) FILTER (WHERE created_at >= ${since} AND course_id = ${courseId}), 0) AS course_cost,
        COUNT(*) FILTER (WHERE status IN ('queued', 'processing', 'failed') AND course_id = ${courseId}) AS course_active
      FROM generation_jobs
      WHERE created_at >= ${since} OR status IN ('queued', 'processing', 'failed')`.execute(
      this.tx.executor(),
    );
    const r = /** @type {any} */ (rows[0]);
    return {
      dailyCost: Number(r.daily_cost),
      dailyActive: Number(r.daily_active),
      courseCost: Number(r.course_cost),
      courseActive: Number(r.course_active),
    };
  }

  /** @type {IGenerationJobRepository['latestForMaterial']} */
  async latestForMaterial(lectureMaterialId) {
    const row = await this.#jobs()
      .select(FIELDS)
      .select((eb) =>
        eb
          .selectFrom('questions as q')
          .select(eb.fn.countAll().as('n'))
          .whereRef('q.generation_job_id', '=', 'j.id')
          .where('q.status', 'in', ['draft', 'approved'])
          .as('live_questions'),
      )
      .where('j.lecture_material_id', '=', lectureMaterialId)
      .orderBy('j.generation_no', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row && /** @type {any} */ ({ ...row, live_questions: Number(row.live_questions) });
  }

  /** @type {IGenerationJobRepository['latestForSourceTest']} */
  async latestForSourceTest(sourceTestId) {
    const { rows } = await sql`
      SELECT j.generation_no,
             bool_and(j.status IN ('done', 'dead')) AS all_final,
             (SELECT count(*)::int FROM questions q
              JOIN generation_jobs g ON g.id = q.generation_job_id
              WHERE g.source_test_id = ${sourceTestId} AND g.generation_no = j.generation_no
                AND q.status IN ('draft', 'approved')) AS live_questions
      FROM generation_jobs j
      WHERE j.source_test_id = ${sourceTestId}
      GROUP BY j.generation_no
      ORDER BY j.generation_no DESC
      LIMIT 1`.execute(this.tx.executor());
    return /** @type {any} */ (rows[0]);
  }

  /** @type {IGenerationJobRepository['insert']} */
  async insert(j) {
    const row = await this.tx
      .executor()
      .insertInto('generation_jobs')
      .values({
        course_id: j.courseId,
        type: j.type,
        lecture_material_id: j.lectureMaterialId ?? null,
        source_test_id: j.sourceTestId ?? null,
        generation_no: j.generationNo,
        question_count: j.questionCount ?? null,
        batch_no: j.batchNo ?? null,
        idempotency_key: j.idempotencyKey,
        requested_by: j.requestedBy,
      })
      .onConflict((oc) => oc.constraint('generation_jobs_idempotency_key').doNothing())
      .returning(FIELDS.map((f) => /** @type {any} */ (f.slice(2))))
      .executeTakeFirst();
    return /** @type {any} */ (row);
  }

  /** @type {IGenerationJobRepository['findByKey']} */
  findByKey(key) {
    return /** @type {any} */ (
      this.#jobs().select(FIELDS).where('j.idempotency_key', '=', key).executeTakeFirst()
    );
  }

  /** @type {IGenerationJobRepository['find']} */
  find(courseId, jobId) {
    return /** @type {any} */ (
      this.#courseJobs(courseId).select(FIELDS).where('j.id', '=', jobId).executeTakeFirst()
    );
  }

  /** @type {IGenerationJobRepository['findMany']} */
  findMany(courseId, ids) {
    if (!ids.length) return Promise.resolve([]);
    return /** @type {any} */ (
      this.#courseJobs(courseId)
        .select(FIELDS)
        .where('j.id', 'in', ids)
        .orderBy('j.created_at')
        .execute()
    );
  }

  /** @type {IGenerationJobRepository['list']} */
  async list(courseId, { status }, page) {
    let base = this.#courseJobs(courseId);
    if (status) base = base.where('j.status', '=', status);
    const [rows, count] = await Promise.all([
      base
        .select(FIELDS)
        .orderBy('j.created_at', 'desc')
        .orderBy('j.id', 'desc')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow(),
    ]);
    return { items: /** @type {any} */ (rows), total: Number(count.n) };
  }

  /** @type {IGenerationJobRepository['lockForProcessing']} */
  lockForProcessing(jobId) {
    return /** @type {any} */ (
      this.#jobs()
        .innerJoin('courses as c', 'c.id', 'j.course_id')
        .leftJoin('lecture_materials as m', 'm.id', 'j.lecture_material_id')
        .leftJoin('topics as t', 't.id', 'm.topic_id')
        .leftJoin('source_tests as s', 's.id', 'j.source_test_id')
        .select(FIELDS)
        .select([
          'j.lecture_material_id',
          'j.source_test_id',
          'm.topic_id',
          'c.deleted_at as course_deleted_at',
          't.archived_at as topic_archived_at',
          sql`coalesce(m.storage_key, s.storage_key)`.as('storage_key'),
          sql`coalesce(m.text_tokens, s.text_tokens)`.as('text_tokens'),
        ])
        .where('j.id', '=', jobId)
        .forUpdate('j')
        .executeTakeFirst()
    );
  }

  /** @type {IGenerationJobRepository['killQueuedForCourse']} */
  async killQueuedForCourse(courseId, reason) {
    const r = await this.tx
      .executor()
      .updateTable('generation_jobs')
      .set({ status: 'dead', error: reason, finished_at: new Date() })
      .where('course_id', '=', courseId)
      .where('status', '=', 'queued')
      .executeTakeFirst();
    return Number(r.numUpdatedRows);
  }

  /** @type {IGenerationJobRepository['update']} */
  async update(jobId, p) {
    await this.tx
      .executor()
      .updateTable('generation_jobs')
      .set({
        ...(p.status !== undefined && { status: p.status }),
        ...(p.attemptsMade !== undefined && { attempts_made: p.attemptsMade }),
        ...(p.error !== undefined && { error: p.error }),
        ...(p.draftsCount !== undefined && { drafts_count: p.draftsCount }),
        ...(p.started && { started_at: sql`COALESCE(started_at, now())` }),
        ...(p.finished && { finished_at: sql`now()` }),
      })
      .where('id', '=', jobId)
      .execute();
  }

  /** @type {IGenerationJobRepository['addUsage']} */
  async addUsage(jobId, u) {
    await this.tx
      .executor()
      .updateTable('generation_jobs')
      .set({
        model: u.model.slice(0, 64),
        tokens_in: sql`tokens_in + ${u.tokensIn}`,
        tokens_out: sql`tokens_out + ${u.tokensOut}`,
        cost_usd: sql`cost_usd + ${u.costUsd}`,
      })
      .where('id', '=', jobId)
      .execute();
  }

  /** @type {IGenerationJobRepository['previousStems']} */
  async previousStems(lectureMaterialId, generationNo) {
    const rows = await this.tx
      .executor()
      .selectFrom('questions as q')
      .innerJoin('generation_jobs as j', 'j.id', 'q.generation_job_id')
      .select('q.stem')
      .where('j.lecture_material_id', '=', lectureMaterialId)
      .where('j.generation_no', '<', generationNo)
      .where('q.status', 'in', ['draft', 'approved'])
      .orderBy('q.created_at', 'desc')
      .orderBy('q.position', 'desc')
      .execute();
    return rows.map((r) => r.stem);
  }

  /** @type {IGenerationJobRepository['listStale']} */
  listStale(createdBefore, startedBefore, limit) {
    return this.tx
      .executor()
      .selectFrom('generation_jobs')
      .select(['id', 'idempotency_key'])
      .where((eb) =>
        eb.or([
          eb('status', '=', 'queued').and('created_at', '<', createdBefore),
          eb('status', 'in', ['processing', 'failed']).and('started_at', '<', startedBefore),
        ]),
      )
      .orderBy('created_at')
      .limit(limit)
      .execute();
  }

  /** @type {IGenerationJobRepository['killUnfinished']} */
  async killUnfinished(jobId, reason) {
    const r = await this.tx
      .executor()
      .updateTable('generation_jobs')
      .set({ status: 'dead', error: reason, finished_at: sql`now()` })
      .where('id', '=', jobId)
      .where('status', 'not in', ['done', 'dead'])
      .executeTakeFirst();
    return r.numUpdatedRows > 0n;
  }
}
