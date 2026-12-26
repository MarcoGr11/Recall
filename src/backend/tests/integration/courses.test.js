// Зріз 2 на справжніх PostgreSQL (роль recall_app) і Redis: HTTP-конвеєр → CourseService,
// InvitationService → PgCourseRepository, PgAttemptRepository. Конкурентне приєднання за
// одноразовим кодом, передача власності, каскади видалення курсу і виключення учасника,
// завершеність курсу, журнал дій (VER-07, SRS-FUN-03…06, SRS-FUN-58, SRS-FUN-65…69, SRS-FUN-76).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { kyivToday } from '../../src/core/modules/courses/index.js';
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
  createAttempt,
  createControlEvent,
  createQuestion,
  createUser,
} from '../helpers/factory.js';

const PASSWORD = 'Kv9#plume-river';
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
        closeCourse: (c) => void rooms.push(`close:${c}`),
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

/** Клієнт API від імені користувача. @param {string} userId */
const as = (userId) => {
  const auth = { Authorization: `Bearer ${issuer.issue(userId, SESSION_ID)}` };
  return {
    get: (/** @type {string} */ p) => request(app).get(`/api/v1${p}`).set(auth),
    del: (/** @type {string} */ p) => request(app).delete(`/api/v1${p}`).set(auth),
    post: (/** @type {string} */ p, /** @type {object} */ b) =>
      request(app).post(`/api/v1${p}`).set(auth).send(b),
    patch: (/** @type {string} */ p, /** @type {object} */ b) =>
      request(app).patch(`/api/v1${p}`).set(auth).send(b),
  };
};

/** Викладач, студент, ще один викладач. */
async function people() {
  return {
    owner: await createUser(db, { email: 'teacher@chnu.edu.ua', displayName: 'Викладач' }),
    student: await createUser(db, { email: 's.petrenko@chnu.edu.ua', displayName: 'Зірка' }),
    co: await createUser(db, { email: 'co@chnu.edu.ua', displayName: 'Асистент' }),
  };
}

/** @param {string} owner @param {object} [body] */
async function createCourse(owner, body = { title: 'Бази даних' }) {
  const res = await as(owner).post('/courses', body);
  expect(res.status).toBe(201);
  return /** @type {string} */ (res.body.id);
}

/** @param {string} owner @param {string} courseId @param {'student' | 'co_instructor'} role */
async function inviteCode(owner, courseId, role) {
  const res = await as(owner).post(`/courses/${courseId}/invite-codes`, { role });
  expect(res.status).toBe(201);
  return /** @type {{ id: string, code: string }} */ (res.body);
}

/** @param {string} user @param {string} code */
const join = (user, code) => as(user).post('/me/memberships', { code });

/** @param {string} owner @param {string} courseId @param {string} user @param {'student' | 'co_instructor'} role */
async function enrol(owner, courseId, user, role) {
  expect((await join(user, (await inviteCode(owner, courseId, role)).code)).status).toBe(201);
}

const audit = () =>
  db
    .selectFrom('audit_log')
    .select(['actor_id', 'action', 'entity', 'entity_id', 'meta'])
    .orderBy('at')
    .execute();
const roles = async (/** @type {string} */ courseId) =>
  Object.fromEntries(
    (
      await db
        .selectFrom('course_members')
        .select(['user_id', 'role'])
        .where('course_id', '=', courseId)
        .execute()
    ).map((r) => [r.user_id, r.role]),
  );

describe('teacher creates a course and a code, student joins (SRS-FUN-03…05, SRS-FUN-07)', () => {
  it('course with ordered topics, owner role, membership via code, members with emails', async () => {
    const { owner, student } = await people();
    const courseId = await createCourse(owner, {
      title: 'Бази даних',
      topics: [{ title: 'Нормалізація' }, { title: 'Індекси' }],
    });
    const topics = await db
      .selectFrom('topics')
      .select(['title', 'position'])
      .where('course_id', '=', courseId)
      .orderBy('position')
      .execute();
    expect(topics).toEqual([
      { title: 'Нормалізація', position: 1 },
      { title: 'Індекси', position: 2 },
    ]);

    const { code } = await inviteCode(owner, courseId, 'student');
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    const joined = await join(student, code);
    expect(joined.status).toBe(201);
    expect(joined.body).toMatchObject({ courseId, courseTitle: 'Бази даних', role: 'student' });

    const mine = await as(student).get('/courses');
    expect(mine.body).toMatchObject({
      total: 1,
      items: [{ id: courseId, myRole: 'student', completed: false }],
    });
    const members = await as(owner).get(`/courses/${courseId}/members`);
    expect(members.body.items).toEqual([
      expect.objectContaining({ userId: owner, role: 'owner', email: 'teacher@chnu.edu.ua' }),
      expect.objectContaining({
        userId: student,
        role: 'student',
        email: 's.petrenko@chnu.edu.ua',
      }),
    ]);
    // Пошта учасників — лише для owner і co_instructor (SRS-FUN-76).
    expect((await as(student).get(`/courses/${courseId}/members`)).status).toBe(403);
    expect((await join(student, code)).body.type).toBe('/problems/already-member');
    expect((await audit()).map((a) => `${a.action}:${a.entity}`)).toEqual([
      'create:course',
      'create:invite_code',
      'create:member',
    ]);
  });

  it('access: outsider → 403, unknown course → 404 (SRS-NFR-SEC-05)', async () => {
    const { owner, student } = await people();
    const courseId = await createCourse(owner);
    expect((await as(student).get(`/courses/${courseId}`)).status).toBe(403);
    const unknown = '0190f3a2-7c1e-7d4a-9b2f-000000000000';
    expect((await as(owner).get(`/courses/${unknown}`)).status).toBe(404);
  });

  it('codes: co_instructor > 2 days → 400; revoked code → 422; foreign code id → 404', async () => {
    const { owner, student, co } = await people();
    const courseId = await createCourse(owner);
    const other = await createCourse(co, { title: 'Інший курс' });
    const tooLong = await as(owner).post(`/courses/${courseId}/invite-codes`, {
      role: 'co_instructor',
      expiresInDays: 3,
    });
    expect(tooLong.status).toBe(400);
    const { id, code } = await inviteCode(owner, courseId, 'student');
    expect((await as(owner).del(`/courses/${courseId}/invite-codes/${id}`)).status).toBe(204);
    expect((await join(student, code)).body.type).toBe('/problems/invite-code-invalid');
    expect((await as(co).del(`/courses/${other}/invite-codes/${id}`)).status).toBe(404);
    const list = await as(owner).get(`/courses/${courseId}/invite-codes`);
    expect(list.body.items).toEqual([
      expect.objectContaining({ id, revokedAt: expect.any(String) }),
    ]);
  });
});

describe('one-time co_instructor code (SRS-FUN-04, GAP-29)', () => {
  it('concurrent joins: exactly one succeeds, the code is marked used', async () => {
    const { owner } = await people();
    const courseId = await createCourse(owner);
    const { id, code } = await inviteCode(owner, courseId, 'co_instructor');
    const users = await Promise.all(
      [1, 2, 3, 4].map((i) => createUser(db, { email: `t${i}@chnu.edu.ua` })),
    );
    const results = await Promise.all(users.map((u) => join(u, code)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 422, 422, 422]);
    const winner = users[results.findIndex((r) => r.status === 201)];
    const row = await db
      .selectFrom('invite_codes')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(row.used_by).toBe(winner);
    expect(row.used_at).toBeInstanceOf(Date);
    expect(await roles(courseId)).toEqual({ [owner]: 'owner', [winner]: 'co_instructor' });
  });

  it('concurrent joins of one user with a student code: one membership, one 409', async () => {
    const { owner, student } = await people();
    const courseId = await createCourse(owner);
    const { code } = await inviteCode(owner, courseId, 'student');
    const results = await Promise.all([join(student, code), join(student, code)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('ownership transfer (SRS-FUN-65)', () => {
  it('wrong password → 403, student target → 422, then roles swap in one transaction', async () => {
    const { owner, student, co } = await people();
    const courseId = await createCourse(owner);
    await enrol(owner, courseId, student, 'student');
    await enrol(owner, courseId, co, 'co_instructor');
    const transfer = (/** @type {string} */ to, password = PASSWORD) =>
      as(owner).post(`/courses/${courseId}/ownership-transfer`, { newOwnerId: to, password });

    expect((await transfer(co, 'wrong-password')).body.type).toBe(
      '/problems/reauthentication-failed',
    );
    expect((await transfer(student)).body.type).toBe('/problems/transfer-target-invalid');
    expect((await transfer(owner)).status).toBe(422);
    expect((await transfer(co)).status).toBe(204);

    expect(await roles(courseId)).toEqual({
      [owner]: 'co_instructor',
      [co]: 'owner',
      [student]: 'student',
    });
    const last = (await audit()).at(-1);
    expect(last).toMatchObject({
      actor_id: owner,
      action: 'transfer_ownership',
      entity: 'course',
      entity_id: courseId,
      meta: { fromUserId: owner, toUserId: co },
    });
    // Попередній owner тепер co_instructor: дії owner → 403 (SRS-FUN-06).
    expect((await as(owner).del(`/courses/${courseId}`)).status).toBe(403);
    expect((await as(owner).del(`/me/memberships/${courseId}`)).status).toBe(204);
    expect((await as(co).del(`/me/memberships/${courseId}`)).body.type).toBe(
      '/problems/owner-cannot-leave',
    );
  });
});

describe('cascades (SRS-FUN-66, SRS-FUN-67, SRS-FUN-69)', () => {
  it('course deletion: read paths → 404, codes revoked, in-progress attempts → expired', async () => {
    const { owner, student, co } = await people();
    const courseId = await createCourse(owner);
    const other = await createCourse(co, { title: 'Інший курс' });
    const { code } = await inviteCode(owner, courseId, 'student');
    expect((await join(student, code)).status).toBe(201);
    const q = await createQuestion(db, courseId, owner);
    const qOther = await createQuestion(db, other, co);
    const practice = await createAttempt(db, {
      userId: student,
      mode: 'practice',
      courseId,
      questionIds: [q],
    });
    const plan = await createAttempt(db, { userId: owner, mode: 'daily_plan', questionIds: [q] });
    const done = await createAttempt(db, {
      userId: co,
      mode: 'practice',
      courseId,
      status: 'finished',
    });
    const foreign = await createAttempt(db, {
      userId: co,
      mode: 'daily_plan',
      questionIds: [qOther],
    });

    expect((await as(owner).del(`/courses/${courseId}`)).status).toBe(204);

    expect(await attemptStatus(db, practice)).toBe('expired');
    expect(await attemptStatus(db, plan)).toBe('expired');
    expect(await attemptStatus(db, done)).toBe('finished');
    expect(await attemptStatus(db, foreign)).toBe('in_progress');
    const codes = await db
      .selectFrom('invite_codes')
      .select('revoked_at')
      .where('course_id', '=', courseId)
      .execute();
    expect(codes.every((c) => c.revoked_at !== null)).toBe(true);
    expect(rooms).toEqual([`close:${courseId}`]);

    expect((await as(owner).get(`/courses/${courseId}`)).status).toBe(404);
    expect((await as(student).get(`/courses/${courseId}/members`)).status).toBe(404);
    expect((await as(owner).del(`/courses/${courseId}`)).status).toBe(404);
    expect((await as(student).get('/courses')).body.total).toBe(0);
    expect((await join(co, code)).body.type).toBe('/problems/invite-code-invalid');
    expect((await as(student).del(`/me/memberships/${courseId}`)).status).toBe(404);
  });

  it('member removal: only his in-progress attempts expire; afterwards → 403', async () => {
    const { owner, student, co } = await people();
    const courseId = await createCourse(owner);
    await enrol(owner, courseId, student, 'student');
    await enrol(owner, courseId, co, 'co_instructor');
    const q = await createQuestion(db, courseId, owner);
    const his = await createAttempt(db, { userId: student, mode: 'daily_plan', questionIds: [q] });
    const theirs = await createAttempt(db, {
      userId: co,
      mode: 'practice',
      courseId,
      questionIds: [q],
    });

    expect((await as(co).del(`/courses/${courseId}/members/${student}`)).status).toBe(403);
    expect((await as(owner).del(`/courses/${courseId}/members/${owner}`)).body.type).toBe(
      '/problems/owner-cannot-be-removed',
    );
    expect((await as(owner).del(`/courses/${courseId}/members/${student}`)).status).toBe(204);
    expect((await as(owner).del(`/courses/${courseId}/members/${student}`)).status).toBe(404);

    expect(await attemptStatus(db, his)).toBe('expired');
    expect(await attemptStatus(db, theirs)).toBe('in_progress');
    expect((await as(student).get(`/courses/${courseId}`)).status).toBe(403);
    expect(rooms).toEqual([`leave:${courseId}:${student}`]);
    expect((await audit()).at(-1)).toMatchObject({
      actor_id: owner,
      action: 'delete',
      entity: 'member',
      entity_id: student,
      meta: { courseId, role: 'student' },
    });
  });

  it('student leaves the course; repeated leave → 404', async () => {
    const { owner, student } = await people();
    const courseId = await createCourse(owner);
    await enrol(owner, courseId, student, 'student');
    const q = await createQuestion(db, courseId, owner);
    const attempt = await createAttempt(db, {
      userId: student,
      mode: 'practice',
      courseId,
      questionIds: [q],
    });
    expect((await as(student).del(`/me/memberships/${courseId}`)).status).toBe(204);
    expect(await attemptStatus(db, attempt)).toBe('expired');
    expect((await as(student).del(`/me/memberships/${courseId}`)).status).toBe(404);
    expect((await audit()).at(-1)).toMatchObject({
      action: 'leave',
      entity: 'member',
      entity_id: student,
    });
  });
});

describe('course completion in GET /courses (SRS-FUN-58)', () => {
  /** Дата за Europe/Kyiv зі зсувом у днях. @param {number} days */
  const kyiv = (days) => {
    const d = new Date(`${kyivToday(new Date())}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  it.each([
    [[], false],
    [[-30, -1], true],
    [[-30, 0], false],
    [[-1, 5], false],
  ])('control events at %j days → completed %s', async (offsets, completed) => {
    const { owner } = await people();
    const courseId = await createCourse(owner);
    for (const days of offsets) await createControlEvent(db, courseId, kyiv(days));
    expect((await as(owner).get('/courses')).body.items[0].completed).toBe(completed);
    expect((await as(owner).get(`/courses/${courseId}`)).body.completed).toBe(completed);
  });
});

describe('PATCH /courses/{courseId}', () => {
  it('title changes; audit update', async () => {
    const { owner } = await people();
    const courseId = await createCourse(owner);
    const res = await as(owner).patch(`/courses/${courseId}`, { title: 'Бази даних 2027' });
    expect(res.status).toBe(200);
    expect(res.body.title).toBe('Бази даних 2027');
    expect((await audit()).at(-1)).toMatchObject({
      action: 'update',
      entity: 'course',
      entity_id: courseId,
    });
  });
});
