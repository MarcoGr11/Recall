// Паралельні транзакції на справжньому PostgreSQL (роль recall_app): порядок блокувань
// «курс → код → користувач» (BR-09) і видалення облікового запису проти змін складу курсу
// (BR-10). Одна транзакція зупиняється «шлюзом» після заданого виклику репозиторію, друга
// виконується до блокування; без виправлень — deadlock (40P01) або курс без власника.
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { createDb } from '../../src/outbound/db/kysely.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { createCourse, freshSchema, TEST_DB, truncateAll } from '../helpers/db.js';
import { createAttempt, createQuestion, createTopic, createUser } from '../helpers/factory.js';

const PASSWORD = 'Kv9#plume-river'; // пароль createUser за замовчуванням
const CODE = 'ABCD2345';

/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;

beforeAll(async () => {
  db = await freshSchema();
  appDb = createDb({ connectionString: TEST_DB.app, max: 4 });
});
afterAll(async () => {
  await Promise.all([appDb.destroy(), db.destroy()]);
});
beforeEach(() => truncateAll(db));

/** Окреме ядро (свої репозиторії) над спільним пулом recall_app. */
function core() {
  const tm = new PgTransactionManager(appDb);
  const repos = createRepositories(tm);
  const c = createCore(
    {
      ...fakeAdapters(),
      transactionManager: tm,
      ...repos,
      logger: createLogger({ name: 'test', level: 'silent' }),
    },
    TEST_CORE_CONFIG,
  );
  return { ...c, repos };
}

/**
 * Шлюз: після першого виклику repo[method] транзакція чекає release().
 * @param {any} repo @param {string} method
 */
function gate(repo, method) {
  /** @type {() => void} */ let reached = () => {};
  /** @type {() => void} */ let release = () => {};
  const atGate = new Promise((r) => (reached = () => r(undefined)));
  const opened = new Promise((r) => (release = () => r(undefined)));
  const original = repo[method].bind(repo);
  repo[method] = async (/** @type {any[]} */ ...args) => {
    const result = await original(...args);
    reached();
    await opened;
    return result;
  };
  return { atGate, release };
}

/** Інша транзакція чекає на блокування (pg_locks, granted = false) або завершилася. */
async function blockedOrDone(/** @type {Promise<unknown>} */ other) {
  const done = other.then(
    () => 'done',
    () => 'done',
  );
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await sql`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`.execute(
      db,
    );
    if (/** @type {any} */ (rows[0]).n > 0) return 'blocked';
    if ((await Promise.race([done, new Promise((r) => setTimeout(() => r(null), 20))])) === 'done')
      return 'done';
  }
  throw new Error('neither blocked nor finished');
}

const settle = (/** @type {Promise<unknown>[]} */ ps) => Promise.allSettled(ps);
const reasons = (/** @type {PromiseSettledResult<unknown>[]} */ rs) =>
  rs.flatMap((r) =>
    r.status === 'rejected' ? [r.reason?.code ?? r.reason?.type ?? r.reason] : [],
  );

/** Кількість owner курсу. @param {string} courseId */
const owners = async (courseId) =>
  (
    await db
      .selectFrom('course_members')
      .select(['user_id'])
      .where('course_id', '=', courseId)
      .where('role', '=', 'owner')
      .execute()
  ).map((r) => r.user_id);

describe('lock order course → invite code → user (BR-09)', () => {
  it('joinCourse and deleteCourse of the same course: no deadlock, both complete', async () => {
    const owner = await createUser(db, { email: 'owner@chnu.edu.ua' });
    const student = await createUser(db, { email: 'student@chnu.edu.ua' });
    const { id: course } = await createCourse(db, owner);
    await db
      .insertInto('invite_codes')
      .values({ course_id: course, code: CODE, role: 'student', created_by: owner })
      .execute();
    const joiner = core();
    const g = gate(joiner.repos.courseRepository, 'findInviteCodeForUpdate');
    const join = joiner.courses.invitationService.joinCourse(student, CODE);
    await g.atGate;
    const del = core().courses.courseService.deleteCourse(owner, course);
    expect(await blockedOrDone(del)).toBe('blocked');
    g.release();
    const results = await settle([join, del]);
    expect(reasons(results)).toEqual([]);
    const row = await db
      .selectFrom('courses')
      .select('deleted_at')
      .where('id', '=', course)
      .executeTakeFirstOrThrow();
    expect(row.deleted_at).not.toBeNull();
  });

  it('deleteCourse and finishing an attempt of the same student: no deadlock (removal reads ReviewState without a lock)', async () => {
    const owner = await createUser(db, { email: 'owner@chnu.edu.ua' });
    const student = await createUser(db, { email: 'student@chnu.edu.ua' });
    const { id: course } = await createCourse(db, owner);
    await db
      .insertInto('course_members')
      .values({ course_id: course, user_id: student, role: 'student' })
      .execute();
    const topic = await createTopic(db, course, 'A');
    const q = [];
    for (let i = 0; i < 2; i += 1)
      q.push(await createQuestion(db, course, owner, { topicId: topic, status: 'approved' }));
    await db
      .insertInto('review_states')
      .values({
        user_id: student,
        topic_id: topic,
        interval_days: 1,
        repetitions: 1,
        next_review: '2026-12-01',
        last_quality: 4,
        reviewed_on: '2026-11-30',
      })
      .execute();
    const practice = await createAttempt(db, {
      userId: student,
      mode: 'practice',
      courseId: course,
      questionIds: q,
    });
    const plan = await createAttempt(db, { userId: student, mode: 'daily_plan', questionIds: q });
    // Видалення блокує спроби за зростанням id: студент завершує спробу з більшим id.
    const [first, second] = [practice, plan].sort();
    const finisher = core();
    const g = gate(finisher.repos.attemptRepository, 'lockOwned');
    const finish = finisher.testing.attemptService.finish(student, second);
    await g.atGate;
    const del = core().courses.courseService.deleteCourse(owner, course);
    expect(await blockedOrDone(del)).toBe('blocked');
    g.release();
    const results = await settle([finish, del]);
    expect(reasons(results)).toEqual([]);
    const statuses = await db
      .selectFrom('attempts')
      .select(['id', 'status'])
      .where('id', 'in', [first, second])
      .execute();
    expect(Object.fromEntries(statuses.map((s) => [s.id, s.status]))).toEqual({
      [first]: 'expired',
      [second]: 'finished',
    });
  });
});

describe('account deletion against course membership changes (BR-10)', () => {
  it('transferOwnership to a co_instructor who is deleting the account → 422, the owner stays', async () => {
    const owner = await createUser(db, { email: 'owner@chnu.edu.ua' });
    const co = await createUser(db, { email: 'co@chnu.edu.ua' });
    const { id: course } = await createCourse(db, owner);
    await db
      .insertInto('course_members')
      .values({ course_id: course, user_id: co, role: 'co_instructor' })
      .execute();
    const deleter = core();
    const g = gate(deleter.repos.userRepository, 'ownsCourses');
    const del = deleter.privacy.privacyService.deleteAccount(co, PASSWORD);
    await g.atGate;
    const transfer = core().courses.courseService.transferOwnership(owner, course, {
      newOwnerId: co,
      password: PASSWORD,
    });
    await blockedOrDone(transfer);
    g.release();
    const results = await settle([del, transfer]);
    expect(results[0].status).toBe('fulfilled');
    expect(reasons(results)).toEqual(['transfer-target-invalid']);
    expect(await owners(course)).toEqual([owner]);
  });

  it('joinCourse by a user who is deleting the account → 401, no membership of a deleted user', async () => {
    const owner = await createUser(db, { email: 'owner@chnu.edu.ua' });
    const student = await createUser(db, { email: 'student@chnu.edu.ua' });
    const { id: course } = await createCourse(db, owner);
    await db
      .insertInto('invite_codes')
      .values({ course_id: course, code: CODE, role: 'student', created_by: owner })
      .execute();
    const deleter = core();
    const g = gate(deleter.repos.userRepository, 'pseudonymize');
    const del = deleter.privacy.privacyService.deleteAccount(student, PASSWORD);
    await g.atGate;
    const join = core().courses.invitationService.joinCourse(student, CODE);
    await blockedOrDone(join);
    g.release();
    const results = await settle([del, join]);
    expect(results[0].status).toBe('fulfilled');
    expect(reasons(results)).toEqual(['unauthorized']);
    const members = await db
      .selectFrom('course_members')
      .select('user_id')
      .where('user_id', '=', student)
      .execute();
    expect(members).toEqual([]);
  });

  it('createCourse by a user who is deleting the account → 401, no course without an owner', async () => {
    const user = await createUser(db, { email: 'teacher@chnu.edu.ua' });
    const deleter = core();
    const g = gate(deleter.repos.userRepository, 'ownsCourses');
    const del = deleter.privacy.privacyService.deleteAccount(user, PASSWORD);
    await g.atGate;
    const create = core().courses.courseService.createCourse(user, { title: 'Мережі' });
    await blockedOrDone(create);
    g.release();
    const results = await settle([del, create]);
    expect(results[0].status).toBe('fulfilled');
    expect(reasons(results)).toEqual(['unauthorized']);
    const orphans = await db
      .selectFrom('courses as c')
      .select('c.id')
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('course_members as m')
              .select('m.user_id')
              .whereRef('m.course_id', '=', 'c.id')
              .where('m.role', '=', 'owner'),
          ),
        ),
      )
      .execute();
    expect(orphans).toEqual([]);
  });
});
