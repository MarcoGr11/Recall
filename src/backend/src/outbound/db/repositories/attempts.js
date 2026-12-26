// PgAttemptRepository: attempts, attempt_questions, answers, answer_options (§2.7). Кожен
// метод читання спроби приймає userId і додає його в WHERE (§2.3.3): чужа спроба не
// повертається.
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IAttemptRepository} IAttemptRepository */

const ATTEMPT_FIELDS = /** @type {const} */ ([
  'id',
  'user_id',
  'course_id',
  'mode',
  'control_event_id',
  'status',
  'started_at',
  'deadline_at',
  'finished_at',
  'result',
]);

/** @implements {IAttemptRepository} */
export class PgAttemptRepository extends PgRepository {
  /**
   * Незавершені спроби курсу (practice, mock_test) і спроби плану на день з питаннями курсу
   * (SRS-FUN-66, SRS-FUN-67); без courseId — усі незавершені спроби користувача (SRS-FUN-48).
   * @type {IAttemptRepository['listInProgressForCourse']}
   */
  async listInProgressForCourse({ courseId, userId }) {
    let query = this.tx
      .executor()
      .selectFrom('attempts')
      .select(['id', 'user_id'])
      .where('status', '=', 'in_progress');
    if (courseId)
      query = query.where((eb) =>
        eb.or([
          eb('course_id', '=', courseId),
          eb.exists(
            eb
              .selectFrom('attempt_questions as aq')
              .innerJoin('questions as q', 'q.id', 'aq.question_id')
              .whereRef('aq.attempt_id', '=', 'attempts.id')
              .where('q.course_id', '=', courseId)
              .select(eb.lit(1).as('one')),
          ),
        ]),
      );
    if (userId) query = query.where('user_id', '=', userId);
    return query.orderBy('id').execute();
  }

  /** @type {IAttemptRepository['listOverdue']} */
  listOverdue(now, limit) {
    return this.tx
      .executor()
      .selectFrom('attempts')
      .select(['id', 'user_id'])
      .where('status', '=', 'in_progress')
      .where('deadline_at', '<', now)
      .orderBy('deadline_at')
      .limit(limit)
      .execute();
  }

  /**
   * Остання за started_at завершена спроба daily_plan (LastPlanAttempt, §2.8.2). Перервана
   * (removal) не враховується (BR-08): лише вона має статус expired до deadline_at — за таймером
   * або запізнілим запитом студента спроба стає expired після нього (§2.8.1, крок 7).
   * @type {IAttemptRepository['findLastPlan']}
   */
  findLastPlan(userId) {
    return this.tx
      .executor()
      .selectFrom('attempts')
      .select(['id', 'started_at'])
      .where('user_id', '=', userId)
      .where('mode', '=', 'daily_plan')
      .where((eb) =>
        eb.or([
          eb('status', '=', 'finished'),
          eb('status', '=', 'expired').and('finished_at', '>', eb.ref('deadline_at')),
        ]),
      )
      .orderBy('started_at', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirst();
  }

  /** @type {IAttemptRepository['findInProgress']} */
  findInProgress(userId, mode) {
    return this.tx
      .executor()
      .selectFrom('attempts')
      .select(['id', 'deadline_at'])
      .where('user_id', '=', userId)
      .where('mode', '=', mode)
      .where('status', '=', 'in_progress')
      .executeTakeFirst();
  }

  /**
   * ON CONFLICT за частковим індексом attempts_one_in_progress_uq: одночасний другий запит
   * чекає на COMMIT першого і отримує undefined (SRS-FUN-15, 409 attempt-in-progress).
   * @type {IAttemptRepository['insert']}
   */
  async insert({ userId, mode, courseId, controlEventId, startedAt, deadlineAt, questions }) {
    const db = this.tx.executor();
    const row = await db
      .insertInto('attempts')
      .values({
        user_id: userId,
        mode,
        course_id: courseId,
        control_event_id: controlEventId,
        started_at: startedAt,
        deadline_at: deadlineAt,
      })
      .onConflict((oc) =>
        oc.columns(['user_id', 'mode']).where('status', '=', sql.lit('in_progress')).doNothing(),
      )
      .returning('id')
      .executeTakeFirst();
    if (!row) return undefined;
    await db
      .insertInto('attempt_questions')
      .values(
        questions.map((q, i) => ({
          attempt_id: row.id,
          question_id: q.questionId,
          position: i + 1,
          option_order: q.optionOrder,
        })),
      )
      .execute();
    return row.id;
  }

  /** @type {IAttemptRepository['findOwned']} */
  findOwned(attemptId, userId) {
    return this.#owned(attemptId, userId).executeTakeFirst();
  }

  /** SELECT … FOR UPDATE (§2.8.1 крок 1). @type {IAttemptRepository['lockOwned']} */
  lockOwned(attemptId, userId) {
    return this.#owned(attemptId, userId).forUpdate().executeTakeFirst();
  }

  /** @param {string} attemptId @param {string} userId */
  #owned(attemptId, userId) {
    return this.tx
      .executor()
      .selectFrom('attempts')
      .select(ATTEMPT_FIELDS)
      .where('id', '=', attemptId)
      .where('user_id', '=', userId);
  }

  /**
   * Питання спроби за position з курсом, темою, варіантами (з is_correct) у порядку
   * option_order і зафіксованою відповіддю.
   * @type {IAttemptRepository['listQuestions']}
   */
  async listQuestions(attemptId) {
    const db = this.tx.executor();
    const [questions, options, answers] = await Promise.all([
      db
        .selectFrom('attempt_questions as aq')
        .innerJoin('questions as q', 'q.id', 'aq.question_id')
        .select([
          'q.id',
          'q.course_id',
          'q.topic_id',
          'q.type',
          'q.answers_voided',
          'q.stem',
          'q.explanation',
          'aq.position',
          'aq.option_order',
        ])
        .where('aq.attempt_id', '=', attemptId)
        .orderBy('aq.position')
        .execute(),
      db
        .selectFrom('attempt_questions as aq')
        .innerJoin('question_options as o', 'o.question_id', 'aq.question_id')
        .select(['o.question_id', 'o.id', 'o.text', 'o.position', 'o.is_correct'])
        .where('aq.attempt_id', '=', attemptId)
        .execute(),
      db
        .selectFrom('answers as a')
        .leftJoin('answer_options as ao', 'ao.answer_id', 'a.id')
        .select(['a.question_id', 'a.is_correct', 'a.answered_at', 'ao.option_id'])
        .where('a.attempt_id', '=', attemptId)
        .orderBy('ao.option_id')
        .execute(),
    ]);
    return questions.map((q) => {
      const own = answers.filter((a) => a.question_id === q.id);
      return {
        ...q,
        options: q.option_order.map((/** @type {number} */ p) => {
          const o = /** @type {any} */ (
            options.find((x) => x.question_id === q.id && x.position === p)
          );
          return { id: o.id, text: o.text, position: o.position, is_correct: o.is_correct };
        }),
        answer: own.length
          ? {
              is_correct: own[0].is_correct,
              answered_at: own[0].answered_at,
              option_ids: own.map((a) => a.option_id),
            }
          : null,
      };
    });
  }

  /**
   * Дані оцінювання (§2.8.1 крок 6.1): тема, курс і правильність відповіді (null — без
   * відповіді); без варіантів, тому задача maintenance не потребує доступу до answer_options.
   * @type {IAttemptRepository['listGrading']}
   */
  listGrading(attemptId) {
    return this.tx
      .executor()
      .selectFrom('attempt_questions as aq')
      .innerJoin('questions as q', 'q.id', 'aq.question_id')
      .leftJoin('answers as a', (j) =>
        j.onRef('a.attempt_id', '=', 'aq.attempt_id').onRef('a.question_id', '=', 'aq.question_id'),
      )
      .select(['q.topic_id', 'q.course_id', 'a.is_correct'])
      .where('aq.attempt_id', '=', attemptId)
      .orderBy('aq.position')
      .execute();
  }

  /**
   * Ідемпотентно за (attempt_id, question_id): повторне надсилання замінює обрані варіанти
   * без нового запису answers (SRS-FUN-16).
   * @type {IAttemptRepository['upsertAnswer']}
   */
  async upsertAnswer({ attemptId, questionId, isCorrect, voided, optionIds, answeredAt }) {
    const db = this.tx.executor();
    const { id } = await db
      .insertInto('answers')
      .values({
        attempt_id: attemptId,
        question_id: questionId,
        is_correct: isCorrect,
        voided,
        answered_at: answeredAt,
      })
      .onConflict((oc) =>
        oc.columns(['attempt_id', 'question_id']).doUpdateSet({
          is_correct: isCorrect,
          voided,
          answered_at: answeredAt,
        }),
      )
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.deleteFrom('answer_options').where('answer_id', '=', id).execute();
    await db
      .insertInto('answer_options')
      .values(
        optionIds.map((optionId) => ({
          answer_id: id,
          option_id: optionId,
          question_id: questionId,
        })),
      )
      .execute();
  }

  /** @type {IAttemptRepository['finish']} */
  async finish(attemptId, { status, finishedAt, result }) {
    await this.tx
      .executor()
      .updateTable('attempts')
      .set({ status, finished_at: finishedAt, result: JSON.stringify(result) })
      .where('id', '=', attemptId)
      .execute();
  }

  /**
   * За спаданням started_at; correctCount незавершеної спроби — 0: кількість правильних
   * відповідей до завершення не розкривається (SRS-FUN-14). Спроби видалених курсів не
   * показуються (рішення 11.12.2026); daily_plan без курсу (course_id NULL) — показується.
   * @type {IAttemptRepository['listForUser']}
   */
  async listForUser(userId, page) {
    const db = this.tx.executor();
    const [items, count] = await Promise.all([
      db
        .selectFrom('attempts as a')
        .select((eb) => [
          'a.id',
          'a.mode',
          'a.status',
          'a.course_id',
          'a.control_event_id',
          'a.started_at',
          'a.finished_at',
          sql`coalesce((a.result ->> 'correctCount')::int, 0)`.as('correct_count'),
          eb
            .selectFrom('attempt_questions as aq')
            .whereRef('aq.attempt_id', '=', 'a.id')
            .select((s) => s.fn.countAll().as('n'))
            .as('total_questions'),
        ])
        .leftJoin('courses as c', 'c.id', 'a.course_id')
        .where('a.user_id', '=', userId)
        .where('c.deleted_at', 'is', null)
        .orderBy('a.started_at', 'desc')
        .orderBy('a.id')
        .limit(page.limit)
        .offset((page.page - 1) * page.limit)
        .execute(),
      db
        .selectFrom('attempts as a')
        .leftJoin('courses as c', 'c.id', 'a.course_id')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('a.user_id', '=', userId)
        .where('c.deleted_at', 'is', null)
        .executeTakeFirstOrThrow(),
    ]);
    return {
      items: items.map((/** @type {any} */ r) => ({
        ...r,
        correct_count: Number(r.correct_count),
        total_questions: Number(r.total_questions),
      })),
      total: Number(count.n),
    };
  }

  /**
   * Неархівні теми невидалених курсів, де користувач — student: останні 10 відповідей без
   * voided для mastery (SRS-FUN-46), кількість відповідей, ReviewState, підтвердження засвоєння
   * і дати заходів для правила завершеності курсу (SRS-FUN-58, SRS-FUN-60). З'єднання через
   * attempt_questions — щоб планувальник не сканував усю таблицю answers (BR-24).
   * @type {IAttemptRepository['listStudentTopics']}
   */
  async listStudentTopics(userId) {
    const { rows } = await sql`
      WITH mine AS (
        SELECT q.topic_id, a.is_correct,
               row_number() OVER (PARTITION BY q.topic_id ORDER BY a.answered_at DESC, a.id) AS rn
        FROM attempts t
        JOIN attempt_questions aq ON aq.attempt_id = t.id
        JOIN answers a ON a.attempt_id = aq.attempt_id AND a.question_id = aq.question_id
        JOIN questions q ON q.id = a.question_id
        WHERE t.user_id = ${userId} AND NOT a.voided
      )
      SELECT c.id AS course_id, c.title AS course_title, tp.id AS topic_id,
             tp.title AS topic_title, tp.position, c.created_at AS course_created_at,
             coalesce((SELECT array_agg(to_char(e.event_date, 'YYYY-MM-DD'))
                       FROM control_event_topics et
                       JOIN control_events e ON e.id = et.control_event_id
                       WHERE et.topic_id = tp.id), '{}') AS event_dates,
             (SELECT count(*) FROM mine WHERE mine.topic_id = tp.id)::int AS answered,
             coalesce((SELECT array_agg(is_correct ORDER BY rn) FROM mine
                       WHERE mine.topic_id = tp.id AND rn <= 10), '{}') AS recent,
             to_char(rs.next_review, 'YYYY-MM-DD') AS next_review,
             mc.confirmed_at,
             (SELECT count(*) FROM control_events e WHERE e.course_id = c.id)::int AS event_count,
             (SELECT to_char(max(e.event_date), 'YYYY-MM-DD') FROM control_events e
              WHERE e.course_id = c.id) AS last_event_date
      FROM course_members m
      JOIN courses c ON c.id = m.course_id AND c.deleted_at IS NULL
      JOIN topics tp ON tp.course_id = c.id AND tp.archived_at IS NULL
      LEFT JOIN review_states rs ON rs.user_id = m.user_id AND rs.topic_id = tp.id
      LEFT JOIN mastery_confirmations mc ON mc.user_id = m.user_id AND mc.topic_id = tp.id
      WHERE m.user_id = ${userId} AND m.role = 'student'
      ORDER BY c.created_at, c.id, tp.position
    `.execute(this.tx.executor());
    return /** @type {any[]} */ (rows);
  }

  /**
   * Теплова карта (SRS-FUN-46, SRS-NFR-PERF-01): сторінка студентів курсу × усі теми курсу
   * одним запитом — без запиту на студента. Засвоєння — з останніх 10 відповідей без voided,
   * як у listStudentTopics; lastActivityAt — остання відповідь на питання курсу, зокрема voided.
   * @type {IAttemptRepository['heatmap']}
   */
  async heatmap(courseId, { page, limit }) {
    const { rows } = await sql`
      WITH st AS (
        SELECT u.id, u.display_name, u.email
        FROM course_members m JOIN users u ON u.id = m.user_id
        WHERE m.course_id = ${courseId} AND m.role = 'student'
        ORDER BY u.display_name, u.id
        LIMIT ${limit} OFFSET ${(page - 1) * limit}
      ),
      ans AS (
        SELECT t.user_id, q.topic_id, a.is_correct, a.voided, a.answered_at,
               row_number() OVER (PARTITION BY t.user_id, q.topic_id, a.voided
                                  ORDER BY a.answered_at DESC, a.id) AS rn
        FROM answers a
        JOIN attempts t ON t.id = a.attempt_id
        JOIN questions q ON q.id = a.question_id
        WHERE q.course_id = ${courseId} AND t.user_id IN (SELECT id FROM st)
      ),
      cells AS (
        SELECT user_id, topic_id,
               (count(*) FILTER (WHERE NOT voided))::int AS answered,
               coalesce(array_agg(is_correct ORDER BY rn) FILTER (WHERE NOT voided AND rn <= 10),
                        '{}') AS recent
        FROM ans GROUP BY user_id, topic_id
      ),
      last AS (SELECT user_id, max(answered_at) AS at FROM ans GROUP BY user_id)
      SELECT n.total, r.*
      FROM (SELECT count(*)::int AS total FROM course_members
            WHERE course_id = ${courseId} AND role = 'student') n
      LEFT JOIN LATERAL (
        SELECT st.id AS user_id, st.display_name, st.email, last.at AS last_activity_at,
               tp.id AS topic_id, coalesce(c.answered, 0) AS answered,
               coalesce(c.recent, '{}') AS recent, (mc.user_id IS NOT NULL) AS confirmed
        FROM st
        LEFT JOIN last ON last.user_id = st.id
        LEFT JOIN topics tp ON tp.course_id = ${courseId}
        LEFT JOIN cells c ON c.user_id = st.id AND c.topic_id = tp.id
        LEFT JOIN mastery_confirmations mc ON mc.user_id = st.id AND mc.topic_id = tp.id
        ORDER BY st.display_name, st.id, tp.position
      ) r ON true
    `.execute(this.tx.executor());
    const all = /** @type {any[]} */ (rows);
    return { total: all[0]?.total ?? 0, rows: all.filter((r) => r.user_id) };
  }

  /**
   * Знімок незавершених спроб з питаннями курсу (SRS-FUN-71): відповіді і правильні — лише
   * на питання цього курсу, агрегат виходів — на всю спробу (SRS-FUN-39).
   * @type {IAttemptRepository['listLive']}
   */
  async listLive(courseId, now) {
    const { rows } = await sql`
      SELECT t.id AS attempt_id, t.user_id, u.display_name, u.email, t.mode, t.started_at,
             t.deadline_at, t.exit_count, t.away_ms,
             (SELECT count(*)::int FROM attempt_events e WHERE e.attempt_id = t.id) AS event_count,
             count(a.id)::int AS answered,
             (count(a.id) FILTER (WHERE a.is_correct))::int AS correct
      FROM attempts t
      JOIN users u ON u.id = t.user_id
      LEFT JOIN answers a ON a.attempt_id = t.id
        AND a.question_id IN (SELECT id FROM questions WHERE course_id = ${courseId})
      WHERE t.status = 'in_progress' AND t.deadline_at > ${now}
        AND EXISTS (SELECT 1 FROM attempt_questions aq JOIN questions q ON q.id = aq.question_id
                    WHERE aq.attempt_id = t.id AND q.course_id = ${courseId})
      GROUP BY t.id, u.id
      ORDER BY t.started_at, t.id
    `.execute(this.tx.executor());
    return /** @type {any[]} */ (rows);
  }

  /** @type {IAttemptRepository['liveState']} */
  async liveState(attemptId) {
    const { rows } = await sql`
      SELECT t.id AS attempt_id, t.user_id, t.mode, t.status, t.started_at, t.deadline_at,
             t.exit_count, t.away_ms,
             (SELECT count(*)::int FROM attempt_events e WHERE e.attempt_id = t.id) AS event_count,
             array(SELECT DISTINCT q.course_id FROM attempt_questions aq
                   JOIN questions q ON q.id = aq.question_id
                   WHERE aq.attempt_id = t.id) AS course_ids
      FROM attempts t WHERE t.id = ${attemptId}
    `.execute(this.tx.executor());
    return /** @type {any} */ (rows[0]);
  }

  /** @type {IAttemptRepository['findConfirmation']} */
  findConfirmation(userId, topicId) {
    return this.tx
      .executor()
      .selectFrom('mastery_confirmations')
      .select(['user_id', 'topic_id', 'confirmed_by', 'confirmed_at'])
      .where('user_id', '=', userId)
      .where('topic_id', '=', topicId)
      .executeTakeFirst();
  }

  /** @type {IAttemptRepository['insertConfirmation']} */
  insertConfirmation({ userId, topicId, confirmedBy }) {
    return this.tx
      .executor()
      .insertInto('mastery_confirmations')
      .values({ user_id: userId, topic_id: topicId, confirmed_by: confirmedBy })
      .onConflict((oc) => oc.columns(['user_id', 'topic_id']).doNothing())
      .returning(['user_id', 'topic_id', 'confirmed_by', 'confirmed_at'])
      .executeTakeFirst();
  }

  /** @type {IAttemptRepository['deleteConfirmation']} */
  async deleteConfirmation(userId, topicId) {
    const r = await this.tx
      .executor()
      .deleteFrom('mastery_confirmations')
      .where('user_id', '=', userId)
      .where('topic_id', '=', topicId)
      .executeTakeFirst();
    return Number(r.numDeletedRows) > 0;
  }
}
