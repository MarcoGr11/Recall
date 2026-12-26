// SQL-сценарії регламенту оператора (docs/engineering/15) виконуються дослівно з документа на
// справжній схемі роллю recall_migrator: зміна схеми, після якої запит регламенту не працює,
// виявляється тут, а не під час ручної дії. Сценарії 2 (SRS-FUN-66) і 3 (SRS-FUN-48) порівнюються
// із застосунком.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { RedisSessionRevocations } from '../../src/outbound/session/redisSessionRevocations.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import {
  connect,
  createCourse,
  freshSchema,
  TEST_DB,
  TEST_REDIS_URL,
  truncateAll,
} from '../helpers/db.js';
import { createAnswer, createAttempt, createQuestion, createUser } from '../helpers/factory.js';

const RUNBOOK = readFileSync(
  new URL('../../../../docs/engineering/15-Регламент оператора.md', import.meta.url),
  'utf8',
);

/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {pg.Client} */ let operator;
/** @type {string} */ let owner;
/** @type {string} */ let student;

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  operator = new pg.Client({ connectionString: TEST_DB.migrator });
  await operator.connect();
  await operator.query(sqlOf('Знімок результату спроби'));
});
afterAll(() => Promise.all([operator.end(), appDb.destroy(), db.destroy()]));
beforeEach(async () => {
  await operator.query('ROLLBACK'); // транзакція попереднього тесту, що не пройшов
  await truncateAll(db);
  owner = await createUser(db, { email: 'teacher@chnu.edu.ua' });
  student = await createUser(db, { email: 'student@chnu.edu.ua' });
});

/** Блок SQL розділу регламенту. @param {string} heading */
function sqlOf(heading) {
  const block = RUNBOOK.split(`## ${heading}`)[1]
    ?.split('\n## ')[0]
    .match(/```sql\n([\s\S]*?)```/)?.[1];
  if (!block) throw new Error(`${heading}: no SQL`);
  return block;
}

/**
 * SQL сценарію до COMMIT: змінні psql (`\set`, `:'name'`) замінено значеннями.
 * @param {number} no @param {Record<string, string>} vars
 */
function scenario(no, vars) {
  const block = sqlOf(`Сценарій ${no}.`);
  if (!block.includes('COMMIT;')) throw new Error(`scenario ${no}: no transaction`);
  return block
    .replace(/^\\set .*$/gm, '')
    .replace('COMMIT;', '')
    .replace(/:'(\w+)'/g, (_, name) => {
      if (!vars[name]) throw new Error(`scenario ${no}: unknown variable ${name}`);
      return pg.escapeLiteral(vars[name]);
    });
}

/** Застосунок над тією самою базою даних (роль recall_app). */
function app() {
  const tm = new PgTransactionManager(appDb);
  return createCore(
    { ...fakeAdapters(), transactionManager: tm, ...createRepositories(tm) },
    TEST_CORE_CONFIG,
  );
}

const audit = async () =>
  (await operator.query('SELECT actor_id, action, entity, entity_id, meta FROM audit_log')).rows;

describe('operator runbook SQL (docs/engineering/15)', () => {
  it('scenario 1 transfers ownership to the co_instructor', async () => {
    const { id: course } = await createCourse(db, owner);
    await db
      .insertInto('course_members')
      .values({ course_id: course, user_id: student, role: 'co_instructor' })
      .execute();

    await operator.query(
      scenario(1, { course_id: course, new_owner_id: student, operator_id: owner }),
    );

    const { rows } = await operator.query('SELECT user_id, role FROM course_members');
    expect(Object.fromEntries(rows.map((r) => [r.user_id, r.role]))).toEqual({
      [owner]: 'co_instructor',
      [student]: 'owner',
    });
    expect(await audit()).toMatchObject([{ actor_id: owner, action: 'transfer_ownership' }]);
    await operator.query('COMMIT');
  });

  it('scenario 2 leaves the same attempts and results as deleteCourse of the application', async () => {
    const { id: course } = await createCourse(db, owner);
    const { id: other } = await createCourse(db, owner);
    let position = 0;
    /** Тема з n питаннями. @param {string} courseId @param {number} n */
    const topicWith = async (courseId, n) => {
      const { id: topicId } = await db
        .insertInto('topics')
        .values({ course_id: courseId, title: 'Тема', position: ++position })
        .returning('id')
        .executeTakeFirstOrThrow();
      const questions = [];
      for (let i = 0; i < n; i += 1)
        questions.push(await createQuestion(db, courseId, owner, { topicId, status: 'approved' }));
      return { topicId, questions };
    };

    // Усі гілки шкали якості (правильних, усього); решта питань — без відповіді.
    const scale = [[0, 1], [1, 1], [1, 2], [2, 2], [9, 10], [3, 4], [3, 5], [2, 5], [1, 3]]; // prettier-ignore
    const parts = [];
    for (const [correct, total] of scale)
      parts.push({ correct, ...(await topicWith(course, total)) });
    const foreign = { correct: 1, ...(await topicWith(other, 1)) };
    // План на день охоплює обидва курси; питання різних тем чергуються.
    const mixed = [foreign, ...parts];
    const plan = await createAttempt(db, {
      userId: student,
      mode: 'daily_plan',
      questionIds: Array.from({ length: 10 }, (_, i) =>
        mixed.flatMap((p) => p.questions.slice(i, i + 1)),
      ).flat(),
    });
    for (const p of mixed)
      for (const questionId of p.questions.slice(0, p.correct))
        await createAnswer(db, { attemptId: plan, questionId });
    // Неправильна відповідь, на відміну від відсутньої, має рядок answers.
    const wrong = await createAnswer(db, { attemptId: plan, questionId: parts[0].questions[0] });
    await db.updateTable('answers').set({ is_correct: false }).where('id', '=', wrong).execute();
    await db
      .insertInto('review_states')
      .values({
        user_id: student,
        topic_id: parts[1].topicId,
        ef: 2.36,
        interval_days: 6,
        repetitions: 2,
        next_review: '2026-10-07',
        last_quality: 4,
        reviewed_on: '2026-10-01',
      })
      .execute();
    const practice = { mode: /** @type {const} */ ('practice'), questionIds: parts[4].questions };
    await createAttempt(db, { ...practice, userId: student, courseId: course });
    await createAttempt(db, {
      ...practice,
      userId: student,
      courseId: course,
      status: 'finished',
    });
    // Спроба іншого курсу не змінюється.
    await createAttempt(db, {
      ...practice,
      userId: owner,
      courseId: other,
      questionIds: foreign.questions,
    });
    await db
      .insertInto('invite_codes')
      .values({ course_id: course, code: 'ABCD2345', role: 'student', created_by: owner })
      .execute();

    const state = async () => ({
      attempts: (
        await operator.query(
          'SELECT id, status, finished_at IS NOT NULL AS done, result FROM attempts ORDER BY id',
        )
      ).rows,
      reviewStates: (await operator.query('SELECT * FROM review_states')).rows,
      codes: (await operator.query('SELECT revoked_at IS NOT NULL AS revoked FROM invite_codes'))
        .rows,
      deleted: (await operator.query('SELECT id FROM courses WHERE deleted_at IS NOT NULL')).rows,
    });

    await operator.query(scenario(2, { course_id: course, operator_id: owner }));
    const manual = await state();
    expect(await audit()).toMatchObject([{ action: 'delete', entity: 'course' }]);
    await operator.query('ROLLBACK');

    await app().courses.courseService.deleteCourse(owner, course);

    expect(manual).toEqual(await state());
    expect(manual.attempts.map((a) => a.status).sort()).toEqual([
      'expired',
      'expired',
      'finished',
      'in_progress',
    ]);
    const { result } = manual.attempts.find((a) => a.id === plan);
    expect(result.topics.map((/** @type {any} */ t) => t.quality)).toEqual([
      4, 0, 4, 3, 5, 5, 4, 3, 2, 1,
    ]);
    expect(result.topics[2]).toMatchObject({ ef: 2.36, nextReview: '2026-10-07' });
  });

  it('scenario 3 leaves the same database as account deletion in the application', async () => {
    const add = (/** @type {string} */ table, /** @type {object | object[]} */ values) =>
      db.insertInto(table).values(values).execute();
    const { id: course } = await createCourse(db, owner);
    const { id: taught } = await createCourse(db, owner);
    // Owner видаленого курсу може видалити обліковий запис (SRS-FUN-48).
    const { id: gone } = await createCourse(db, student);
    await db
      .updateTable('courses')
      .set({ deleted_at: new Date() })
      .where('id', '=', gone)
      .execute();
    const other = await createUser(db, { email: 'other@chnu.edu.ua' });
    await add('course_members', [
      { course_id: course, user_id: student, role: 'student' },
      { course_id: taught, user_id: student, role: 'co_instructor' },
      { course_id: course, user_id: other, role: 'student' },
    ]);
    const { id: topicId } = await db
      .insertInto('topics')
      .values({ course_id: course, title: 'Тема', position: 1 })
      .returning('id')
      .executeTakeFirstOrThrow();
    const q = await createQuestion(db, course, owner, { topicId, status: 'approved' });
    // Однакові дані двох студентів: рядки другого не повинні змінитися.
    for (const [n, userId] of [student, other].entries()) {
      const plan = await createAttempt(db, { userId, mode: 'daily_plan', questionIds: [q] });
      const practice = { userId, mode: /** @type {const} */ ('practice'), courseId: course };
      const done = await createAttempt(db, { ...practice, questionIds: [q], status: 'finished' });
      for (const attemptId of [plan, done]) {
        await createAnswer(db, { attemptId, questionId: q });
        await add('attempt_events', {
          attempt_id: attemptId,
          client_event_id: crypto.randomUUID(),
          type: 'app_background',
          occurred_at: new Date(),
        });
      }
      await add('review_states', {
        user_id: userId,
        topic_id: topicId,
        interval_days: 1,
        repetitions: 1,
        next_review: '2026-10-07',
        last_quality: 4,
        reviewed_on: '2026-10-06',
      });
      await add('mastery_confirmations', {
        user_id: userId,
        topic_id: topicId,
        confirmed_by: owner,
      });
      const token = (/** @type {number} */ b) => ({
        user_id: userId,
        token_hash: Buffer.alloc(32, b + n),
        expires_at: new Date(Date.now() + 3_600_000),
      });
      await add('email_verification_tokens', token(10));
      await add('password_reset_tokens', token(20));
      await add('refresh_tokens', { ...token(30), family_id: crypto.randomUUID() });
    }
    const { rows: tables } = await operator.query(`SELECT tablename AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename NOT LIKE 'kysely_%' AND tablename <> 'audit_log'
      ORDER BY 1`);
    const { rows: clock } = await operator.query('SELECT to_jsonb(clock_timestamp()) AS at');
    /** Усі таблиці, крім журналу; час, змінений після підготовки даних, — «now». */
    const state = async () => {
      /** @type {Record<string, any[]>} */ const all = {};
      for (const { name } of tables)
        all[name] = (
          await operator.query(`SELECT to_jsonb(t) AS row FROM ${name} t ORDER BY to_jsonb(t)`)
        ).rows
          .map(({ row }) =>
            JSON.stringify(row, (_, v) =>
              typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && v > clock[0].at ? 'now' : v,
            ),
          )
          .sort();
      return all;
    };

    await operator.query(scenario(3, { user_id: student, operator_id: owner }));
    const manual = await state();
    const [manualAudit] = await audit();
    await operator.query('ROLLBACK');

    await app().privacy.privacyService.deleteAccount(student, 'Kv9#plume-river');

    expect(manual).toEqual(await state());
    expect(manual.mastery_confirmations).toHaveLength(1);
    const [appAudit] = await audit();
    // Виконавець ручної дії — оператор; склад курсів у журналі той самий.
    expect(manualAudit).toMatchObject({
      actor_id: owner,
      action: 'delete',
      entity: 'user',
      entity_id: student,
      meta: { reason: 'operator' },
    });
    expect(manualAudit.meta.courseIds?.sort()).toEqual(appAudit.meta.courseIds.sort());
  });

  it('scenario 3 revokes issued access tokens with the key and lifetime the application reads', async () => {
    const [, prefix, ttl] =
      RUNBOOK.match(/SET "(revoked:user:)\$1" "\$\(\(\$\(date \+%s\) \+ 1\)\)000" EX (\d+)/) ?? [];
    expect(Number(ttl)).toBeGreaterThanOrEqual(930); // строк токена 900 с + допуск 30 с
    const redis = createRedis(TEST_REDIS_URL, () => {});
    try {
      const user = { id: student, sessionId: crypto.randomUUID(), iat: Date.now() / 1000 };
      const revocations = new RedisSessionRevocations(redis, { warn() {}, error() {} });
      expect(await revocations.isRevoked(user)).toBe(false);
      const mark = `${Math.floor(Date.now() / 1000) + 1}000`;
      await redis.set(`${prefix}${student}`, mark, 'EX', Number(ttl));
      expect(await revocations.isRevoked(user)).toBe(true);
      await redis.del(`${prefix}${student}`);
    } finally {
      redis.disconnect();
    }
  });
});
