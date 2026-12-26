// PgQuestionWriteRepository: питання курсу для owner і co_instructor — з ознакою правильності
// варіантів (§2.7.1); лише в межах курсу зі шляху і невидаленого курсу (SRS-FUN-66).
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IQuestionWriteRepository} IQuestionWriteRepository */
/** @typedef {import('../../../core/ports/index.js').QuestionRow} QuestionRow */

const FIELDS = /** @type {const} */ ([
  'q.id',
  'q.topic_id',
  'q.type',
  'q.status',
  'q.source',
  'q.stem',
  'q.explanation',
  'q.version',
  'q.generation_job_id',
  'q.reject_reason',
  'q.replaces_question_id',
  'q.created_at',
]);

/** @param {{ page: number, limit: number }} p */
const offset = (p) => (p.page - 1) * p.limit;

/** @implements {IQuestionWriteRepository} */
export class PgQuestionWriteRepository extends PgRepository {
  /** Питання невидаленого курсу. @param {string} courseId */
  #questions(courseId) {
    return this.tx
      .executor()
      .selectFrom('questions as q')
      .innerJoin('courses as c', 'c.id', 'q.course_id')
      .where('q.course_id', '=', courseId)
      .where('c.deleted_at', 'is', null);
  }

  /** @param {any[]} rows @returns {Promise<QuestionRow[]>} */
  async #withOptions(rows) {
    if (!rows.length) return [];
    const options = await this.tx
      .executor()
      .selectFrom('question_options')
      .select(['question_id', 'id', 'text', 'is_correct', 'position'])
      .where(
        'question_id',
        'in',
        rows.map((r) => r.id),
      )
      .orderBy('position')
      .execute();
    return rows.map((r) => ({
      ...r,
      options: options
        .filter((o) => o.question_id === r.id)
        .map(({ id, text, is_correct, position }) => ({ id, text, is_correct, position })),
    }));
  }

  /** @type {IQuestionWriteRepository['list']} */
  async list(courseId, { status, topicId, generationJobId }, page) {
    let base = this.#questions(courseId).where('q.status', '=', status);
    if (topicId) base = base.where('q.topic_id', '=', topicId);
    if (generationJobId) base = base.where('q.generation_job_id', '=', generationJobId);
    const [rows, count] = await Promise.all([
      base
        .select(FIELDS)
        .orderBy('q.created_at')
        .orderBy('q.id')
        .limit(page.limit)
        .offset(offset(page))
        .execute(),
      base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow(),
    ]);
    return { items: await this.#withOptions(rows), total: Number(count.n) };
  }

  /** @type {IQuestionWriteRepository['findForUpdate']} */
  async findForUpdate(courseId, questionId) {
    const row = await this.#questions(courseId)
      .select(FIELDS)
      .where('q.id', '=', questionId)
      .forUpdate('q')
      .executeTakeFirst();
    return row && (await this.#withOptions([row]))[0];
  }

  /** @type {IQuestionWriteRepository['listStems']} */
  listStems(courseId, topicId) {
    return this.#questions(courseId)
      .select(['q.id', 'q.stem'])
      .where('q.topic_id', '=', topicId)
      .where('q.status', 'in', ['draft', 'approved'])
      .orderBy('q.created_at')
      .execute();
  }

  /** @type {IQuestionWriteRepository['insertManual']} */
  async insertManual(q) {
    const db = this.tx.executor();
    const { id } = await db
      .insertInto('questions')
      .values({
        course_id: q.courseId,
        topic_id: q.topicId,
        type: q.type,
        status: 'approved',
        source: 'manual',
        stem: q.stem,
        explanation: q.explanation,
        created_by: q.authorId,
        approved_by: q.authorId,
        approved_at: new Date(),
        replaces_question_id: q.replacesQuestionId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.#insertOptions(id, q.options);
    return id;
  }

  /** @type {IQuestionWriteRepository['update']} */
  async update(questionId, { topicId, type, stem, explanation, options }) {
    const db = this.tx.executor();
    await db
      .updateTable('questions')
      .set({
        ...(topicId !== undefined && { topic_id: topicId }),
        ...(type !== undefined && { type }),
        ...(stem !== undefined && { stem }),
        ...(explanation !== undefined && { explanation }),
        version: sql`version + 1`,
        updated_at: new Date(),
      })
      .where('id', '=', questionId)
      .execute();
    if (options) {
      await db.deleteFrom('question_options').where('question_id', '=', questionId).execute();
      await this.#insertOptions(questionId, options);
    }
  }

  /** @type {IQuestionWriteRepository['updateOptionTexts']} */
  async updateOptionTexts(questionId, texts) {
    await sql`UPDATE question_options o SET text = v.text
      FROM unnest(${texts}::text[]) WITH ORDINALITY AS v(text, pos)
      WHERE o.question_id = ${questionId} AND o.position = v.pos`.execute(this.tx.executor());
  }

  /** @type {IQuestionWriteRepository['retire']} */
  async retire(questionId, answersVoided) {
    await this.tx
      .executor()
      .updateTable('questions')
      .set({
        status: 'retired',
        answers_voided: answersVoided,
        version: sql`version + 1`,
        updated_at: new Date(),
      })
      .where('id', '=', questionId)
      .execute();
  }

  /** @type {IQuestionWriteRepository['voidAnswers']} */
  async voidAnswers(questionId) {
    const result = await this.tx
      .executor()
      .updateTable('answers')
      .set({ voided: true })
      .where('question_id', '=', questionId)
      .where('voided', '=', false)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  /** @type {IQuestionWriteRepository['lockMany']} */
  lockMany(courseId, ids) {
    return this.#questions(courseId)
      .select(['q.id', 'q.status', 'q.version'])
      .where('q.id', 'in', ids)
      .orderBy('q.id')
      .forUpdate('q')
      .execute();
  }

  /** @type {IQuestionWriteRepository['approve']} */
  async approve(ids, userId) {
    await this.tx
      .executor()
      .updateTable('questions')
      .set({
        status: 'approved',
        approved_by: userId,
        approved_at: new Date(),
        version: sql`version + 1`,
        updated_at: new Date(),
      })
      .where('id', 'in', ids)
      .execute();
  }

  /** @type {IQuestionWriteRepository['reject']} */
  async reject(questionId, reason) {
    await this.tx
      .executor()
      .updateTable('questions')
      .set({
        status: 'rejected',
        reject_reason: reason,
        version: sql`version + 1`,
        updated_at: new Date(),
      })
      .where('id', '=', questionId)
      .execute();
  }

  /** @type {IQuestionWriteRepository['insertDrafts']} */
  async insertDrafts({ courseId, topicId, jobId, sourceTestId, items }) {
    const inserted = await this.tx
      .executor()
      .insertInto('questions')
      .values(
        items.map((q, i) => ({
          course_id: courseId,
          topic_id: /** @type {string} */ (q.topicId ?? topicId),
          type: q.type,
          status: 'draft',
          source: sourceTestId ? 'source_test' : 'lecture',
          source_test_id: sourceTestId ?? null,
          stem: q.stem,
          explanation: q.explanation,
          generation_job_id: jobId,
          position: i + 1,
        })),
      )
      .onConflict((oc) => oc.constraint('questions_job_position_key').doNothing())
      .returning(['id', 'position'])
      .execute();
    for (const { id, position } of inserted)
      await this.#insertOptions(id, items[position - 1].options);
    return inserted.length;
  }

  /** @param {string} questionId @param {{ text: string, isCorrect: boolean }[]} options */
  async #insertOptions(questionId, options) {
    await this.tx
      .executor()
      .insertInto('question_options')
      .values(
        options.map((o, i) => ({
          question_id: questionId,
          text: o.text,
          is_correct: o.isCorrect,
          position: i + 1,
        })),
      )
      .execute();
  }
}
