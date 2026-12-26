// Зріз 9 на справжніх PostgreSQL (роль recall_app) і Redis: HTTP-конвеєр → PrivacyService →
// PgUserRepository, PgAttemptRepository. Видалення облікового запису з псевдонімізацією:
// повторна автентифікація, відмова власнику курсу, склад видалених і збережених даних, повторна
// реєстрація тієї самої адреси (VER-17, SRS-FUN-48, GAP-15, GAP-51).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { TERMS_VERSION } from '../../src/core/modules/identity/index.js';
import { createApp } from '../../src/inbound/http/app.js';
import {
  createTokenIssuer,
  createTokenVerifier,
} from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { SESSION_ID, TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';
import {
  attemptStatus,
  createAnswer,
  createAttempt,
  createQuestion,
  createUser,
} from '../helpers/factory.js';

const PASSWORD = 'Kv9#plume-river';
const EMAIL = 's.petrenko@chnu.edu.ua';
const issuer = createTokenIssuer(TEST_ENV);

/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {import('ioredis').Redis} */ let redis;
/** @type {import('express').Express} */ let app;
/** @type {string[]} */ let rooms;

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  redis = createRedis(TEST_REDIS_URL, () => {});
  const tm = new PgTransactionManager(appDb);
  const logger = createLogger({ name: 'test', level: 'silent' });
  const core = createCore(
    {
      ...fakeAdapters(),
      transactionManager: tm,
      ...createRepositories(tm),
      logger,
      accessTokenIssuer: issuer,
      courseRooms: {
        closeCourse: () => {},
        removeUser: (c, u) => void rooms.push(`leave:${c}:${u}`),
        disconnectUser: () => {},
        disconnectSession: () => {},
      },
    },
    TEST_CORE_CONFIG,
  );
  app = await createApp({
    core,
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });
});
afterAll(async () => {
  await redis.quit();
  await appDb.destroy();
  await db.destroy();
});
beforeEach(async () => {
  await truncateAll(db);
  await redis.flushdb();
  rooms = [];
});

/** @param {string} userId */
const as = (userId) => {
  const auth = { Authorization: `Bearer ${issuer.issue(userId, SESSION_ID)}` };
  return {
    get: (/** @type {string} */ p) => request(app).get(`/api/v1${p}`).set(auth),
    del: (/** @type {string} */ p) => request(app).delete(`/api/v1${p}`).set(auth),
    post: (/** @type {string} */ p, /** @type {object} */ b) =>
      request(app).post(`/api/v1${p}`).set(auth).send(b),
  };
};
const post = (/** @type {string} */ p, /** @type {object} */ b) =>
  request(app).post(`/api/v1${p}`).send(b);
const count = async (/** @type {string} */ table, /** @type {string} */ userId) =>
  Number(
    (
      await db
        .selectFrom(table)
        .select((eb) => eb.fn.countAll().as('n'))
        .where('user_id', '=', userId)
        .executeTakeFirstOrThrow()
    ).n,
  );

/** Курс викладача, студент і co_instructor у ньому; дані студента в усіх таблицях. */
async function world() {
  const owner = await createUser(db, { email: 'teacher@chnu.edu.ua', displayName: 'Викладач' });
  const student = await createUser(db, { email: EMAIL, displayName: 'Зірка' });
  const co = await createUser(db, { email: 'co@chnu.edu.ua', displayName: 'Асистент' });
  const created = await as(owner).post('/courses', { title: 'Бази даних' });
  expect(created.status).toBe(201);
  const courseId = /** @type {string} */ (created.body.id);
  for (const [user, role] of /** @type {const} */ ([
    [student, 'student'],
    [co, 'co_instructor'],
  ])) {
    const invite = await as(owner).post(`/courses/${courseId}/invite-codes`, { role });
    expect((await as(user).post('/me/memberships', { code: invite.body.code })).status).toBe(201);
  }
  const questionId = await createQuestion(db, courseId, owner, { status: 'approved' });
  const { topic_id: topicId } = await db
    .selectFrom('questions')
    .select('topic_id')
    .where('id', '=', questionId)
    .executeTakeFirstOrThrow();
  const finished = await createAttempt(db, {
    userId: student,
    mode: 'practice',
    courseId,
    questionIds: [questionId],
    status: 'finished',
  });
  await createAnswer(db, { attemptId: finished, questionId });
  const open = await createAttempt(db, {
    userId: student,
    mode: 'practice',
    courseId,
    questionIds: [questionId],
  });
  await db
    .insertInto('attempt_events')
    .values({
      attempt_id: finished,
      client_event_id: crypto.randomUUID(),
      type: 'app_background',
      occurred_at: new Date(),
    })
    .execute();
  await db
    .insertInto('review_states')
    .values({
      user_id: student,
      topic_id: topicId,
      interval_days: 1,
      repetitions: 1,
      next_review: '2026-12-12',
      last_quality: 4,
      reviewed_on: '2026-12-11',
    })
    .execute();
  await db
    .insertInto('mastery_confirmations')
    .values({ user_id: student, topic_id: topicId, confirmed_by: owner })
    .execute();
  return { owner, student, co, courseId, finished, open };
}

describe('account deletion with pseudonymization (SRS-FUN-48)', () => {
  it('wrong password → 403 and nothing changes', async () => {
    const { student } = await world();
    const res = await as(student).post('/me/deletion', { password: 'wrong-pass-1' });
    expect(res.status).toBe(403);
    expect(res.body.type).toBe('/problems/reauthentication-failed');
    expect(await count('course_members', student)).toBe(1);
    expect((await as(student).get('/me')).status).toBe(200);
  });

  it('owner of a live course → 409 owner-has-courses; after course deletion → 204', async () => {
    const { owner, courseId } = await world();
    const res = await as(owner).post('/me/deletion', { password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('/problems/owner-has-courses');
    expect((await as(owner).del(`/courses/${courseId}`)).status).toBe(204);
    expect((await as(owner).post('/me/deletion', { password: PASSWORD })).status).toBe(204);
  });

  it('pseudonymizes the user, deletes personal state, keeps answers, ends sessions', async () => {
    const { owner, student, courseId, finished, open } = await world();
    const { refreshToken } = (await post('/auth/login', { email: EMAIL, password: PASSWORD })).body;

    expect((await as(student).post('/me/deletion', { password: PASSWORD })).status).toBe(204);

    const user = await db
      .selectFrom('users')
      .select(['email', 'display_name', 'deleted_at', 'password_hash'])
      .where('id', '=', student)
      .executeTakeFirstOrThrow();
    expect(user).toMatchObject({
      email: `deleted-${student}@invalid`,
      display_name: 'Видалений користувач',
      password_hash: '!',
    });
    expect(user.deleted_at).toBeInstanceOf(Date);
    for (const table of ['course_members', 'review_states', 'mastery_confirmations'])
      expect(await count(table, student), table).toBe(0);
    expect(
      await db
        .selectFrom('attempt_events')
        .select('id')
        .where('attempt_id', '=', finished)
        .execute(),
    ).toEqual([]);
    // Спроби і відповіді лишаються в агрегатах курсу; незавершена — expired.
    expect(await attemptStatus(db, finished)).toBe('finished');
    expect(await attemptStatus(db, open)).toBe('expired');
    expect(
      await db.selectFrom('answers').select('id').where('attempt_id', '=', finished).execute(),
    ).toHaveLength(1);

    // Сесії завершено: access-токен → 401, refresh відкликано, вхід за старою адресою — 401.
    expect((await as(student).get('/me')).status).toBe(401);
    expect((await post('/auth/refresh', { refreshToken })).status).toBe(401);
    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(401);

    // Викладач не бачить студента серед учасників; кімнати курсу залишено; журнал аудиту.
    const members = await as(owner).get(`/courses/${courseId}/members`);
    expect(members.body.items.map((/** @type {any} */ m) => m.userId)).not.toContain(student);
    expect(rooms).toEqual([`leave:${courseId}:${student}`]);
    expect(
      await db
        .selectFrom('audit_log')
        .select(['actor_id', 'action', 'entity', 'entity_id', 'meta'])
        .where('entity', '=', 'user')
        .execute(),
    ).toEqual([
      {
        actor_id: student,
        action: 'delete',
        entity: 'user',
        entity_id: student,
        meta: { courseIds: [courseId] },
      },
    ]);
  });

  it('the same address can be registered again as a new account', async () => {
    const { student } = await world();
    expect((await as(student).post('/me/deletion', { password: PASSWORD })).status).toBe(204);
    const reg = await post('/auth/register', {
      email: EMAIL,
      password: PASSWORD,
      displayName: 'Зірка',
      termsVersion: TERMS_VERSION,
    });
    expect(reg.status).toBe(202);
    const fresh = await db
      .selectFrom('users')
      .select(['id', 'deleted_at'])
      .where('email', '=', EMAIL)
      .executeTakeFirstOrThrow();
    expect(fresh.id).not.toBe(student);
    expect(fresh.deleted_at).toBeNull();
  });
});
