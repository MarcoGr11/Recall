// Канал Socket.io (§2.4, SRS-FUN-43, SRS-FUN-44, SRS-FUN-66, SRS-FUN-67) на справжніх
// PostgreSQL і Redis через socket.io-client: handshake лише з дійсним токеном, кімната курсу —
// лише owner і co_instructor, події прогресу після COMMIT, вихід з кімнати після виключення
// або видалення курсу, auth.expired за строком токена, ліміт подій клієнта.
import { createServer } from 'node:http';
import { sql } from 'kysely';
import { io as connectClient } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { createApp } from '../../src/inbound/http/app.js';
import { createTokenVerifier } from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createCourseRooms } from '../../src/inbound/socket/courseRooms.js';
import {
  attachProgressGateway,
  EVENTS_PER_MINUTE,
} from '../../src/inbound/socket/progressGateway.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { signToken, TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';
import {
  createControlEvent,
  createQuestion,
  createSourceTest,
  createUser,
} from '../helpers/factory.js';

const logger = createLogger({ name: 'test', level: 'silent' });
/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {import('ioredis').Redis} */ let redis;
/** @type {import('node:http').Server} */ let server;
/** @type {import('express').Express} */ let app;
/** @type {import('socket.io').Server} */ let gateway;
let url = '';
/** @type {import('socket.io-client').Socket[]} */
const clients = [];

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  redis = createRedis(TEST_REDIS_URL, () => {});
  const tm = new PgTransactionManager(appDb);
  const courseRooms = createCourseRooms();
  const core = createCore(
    { ...fakeAdapters(), transactionManager: tm, ...createRepositories(tm), courseRooms, logger },
    TEST_CORE_CONFIG,
  );
  const verifyToken = createTokenVerifier(/** @type {any} */ (TEST_ENV));
  app = await createApp({
    core,
    logger,
    verifyToken,
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });
  server = createServer(app);
  gateway = attachProgressGateway(server, { core, verifyToken, logger });
  courseRooms.bind(gateway);
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
  url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
});
afterAll(async () => {
  await new Promise((r) => gateway.close(() => r(null)));
  await redis.quit();
  await Promise.all([appDb.destroy(), db.destroy()]);
});
beforeEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await truncateAll(db);
  await redis.flushdb();
});

/** @param {string | undefined} token */
function client(token) {
  const socket = connectClient(url, {
    auth: token === undefined ? {} : { token },
    transports: ['websocket'],
    reconnection: false,
  });
  clients.push(socket);
  return socket;
}

/** Підключення з очікуванням connect. @param {string} userId @param {object} [options] */
async function connected(userId, options) {
  const socket = client(signToken({ sub: userId }, options));
  await new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(null));
    socket.once('connect_error', reject);
  });
  return socket;
}

/** Наступна подія або помилка за тайм-аутом. @param {import('socket.io-client').Socket} s @param {string} event */
const next = (s, event, ms = 3000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event}`)), ms);
    s.once(event, (/** @type {any} */ body) => {
      clearTimeout(timer);
      resolve(body);
    });
  });

/** Немає події протягом ms. @param {import('socket.io-client').Socket} s @param {string} event */
const silence = (s, event, ms = 400) =>
  new Promise((resolve, reject) => {
    const fail = () => reject(new Error(`unexpected ${event}`));
    s.once(event, fail);
    setTimeout(() => {
      s.off(event, fail);
      resolve(null);
    }, ms);
  });

/** @param {import('socket.io-client').Socket} s @param {unknown} payload */
const join = (s, payload, event = 'course.join') => s.timeout(3000).emitWithAck(event, payload);

/** @param {string} userId */
const as = (userId) => {
  const auth = { Authorization: `Bearer ${signToken({ sub: userId })}` };
  return {
    post: (/** @type {string} */ p, /** @type {object} */ b = {}) =>
      request(app).post(`/api/v1${p}`).set(auth).send(b),
    del: (/** @type {string} */ p) => request(app).delete(`/api/v1${p}`).set(auth),
  };
};

/** Курс з темою, двома схваленими питаннями, власником, співвикладачем і студентом. */
async function course() {
  const n = crypto.randomUUID().slice(0, 8);
  const owner = await createUser(db, { email: `owner-${n}@chnu.edu.ua` });
  const co = await createUser(db, { email: `co-${n}@chnu.edu.ua` });
  const student = await createUser(db, { email: `st-${n}@chnu.edu.ua` });
  const res = await as(owner).post('/courses', { title: 'Бази даних', topics: [{ title: 'A' }] });
  const id = /** @type {string} */ (res.body.id);
  await db
    .insertInto('course_members')
    .values([
      { course_id: id, user_id: co, role: 'co_instructor' },
      { course_id: id, user_id: student, role: 'student' },
    ])
    .execute();
  const { id: topicId } = await db
    .selectFrom('topics')
    .select('id')
    .where('course_id', '=', id)
    .executeTakeFirstOrThrow();
  for (let i = 0; i < 2; i++) await createQuestion(db, id, owner, { topicId, status: 'approved' });
  return { owner, co, student, id, topicId };
}

/** Правильний варіант питання. @param {string} questionId */
const correctOption = async (questionId) =>
  (
    await db
      .selectFrom('question_options')
      .select('id')
      .where('question_id', '=', questionId)
      .where('is_correct', '=', true)
      .executeTakeFirstOrThrow()
  ).id;

describe('handshake (SRS-FUN-44)', () => {
  it.each([
    ['without a token', undefined],
    ['with an expired token', signToken({}, { expiresIn: -120 })],
    ['with a foreign signature', 'eyJhbGciOiJIUzI1NiJ9.e30.x'],
  ])('%s → connect_error unauthorized', async (_, token) => {
    const err = await next(client(token), 'connect_error');
    expect(/** @type {Error} */ (err).message).toBe('unauthorized');
  });

  it('token expiry during the connection → auth.expired and disconnect', async () => {
    const c = await course();
    const socket = await connected(c.owner, { expiresIn: 1 });
    const [expired, closed] = [next(socket, 'auth.expired'), next(socket, 'disconnect')];
    await expired;
    expect(await closed).toBe('io server disconnect');
  });
});

describe('course room (A-23, A-25)', () => {
  it('student and outsider cannot join; owner and co-instructor can', async () => {
    const c = await course();
    const outsider = await createUser(db, { email: 'outsider@chnu.edu.ua' });
    expect(await join(await connected(c.student), { courseId: c.id })).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(await join(await connected(outsider), { courseId: c.id })).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect(await join(await connected(c.owner), { courseId: c.id })).toEqual({ ok: true });
    expect(await join(await connected(c.co), { courseId: c.id })).toEqual({ ok: true });
  });

  it('events outside the schema → validation-error; over the limit → rate-limited', async () => {
    const c = await course();
    const s = await connected(c.owner);
    expect(await join(s, { courseId: 'not-a-uuid' })).toEqual({
      ok: false,
      error: 'validation-error',
    });
    expect(await join(s, { courseId: c.id, extra: 1 })).toEqual({
      ok: false,
      error: 'validation-error',
    });
    expect(await join(s, {}, 'attempt.answered')).toEqual({ ok: false, error: 'validation-error' });
    for (let i = 3; i < EVENTS_PER_MINUTE; i++) await join(s, {});
    expect(await join(s, { courseId: c.id })).toEqual({ ok: false, error: 'rate-limited' });
    expect(s.connected).toBe(true);
  });
});

describe('progress events after COMMIT (SRS-FUN-43)', () => {
  it('teacher receives started, answered, events and finished; the student does not', async () => {
    const c = await course();
    const teacher = await connected(c.co);
    await join(teacher, { courseId: c.id });
    const studentSocket = await connected(c.student);

    const started = next(teacher, 'attempt.started');
    const attempt = (
      await as(c.student).post('/attempts', {
        mode: 'practice',
        courseId: c.id,
        topicId: c.topicId,
      })
    ).body;
    expect(await started).toEqual({
      attemptId: attempt.id,
      studentId: c.student,
      mode: 'practice',
      startedAt: attempt.startedAt,
      deadlineAt: attempt.deadlineAt,
    });

    const answered = next(teacher, 'attempt.answered');
    const mute = silence(studentSocket, 'attempt.answered');
    const questionId = attempt.questions[0].questionId;
    await as(c.student).post(`/attempts/${attempt.id}/answers`, {
      questionId,
      optionIds: [await correctOption(questionId)],
    });
    expect(await answered).toEqual({
      studentId: c.student,
      topicId: c.topicId,
      attemptId: attempt.id,
      correct: true,
      q: expect.any(Number),
      timestamp: expect.any(String),
    });
    await mute;

    const events = next(teacher, 'attempt.events');
    await as(c.student).post(`/attempts/${attempt.id}/events`, {
      totals: { exitCount: 1, awayMs: 4000 },
    });
    expect(await events).toMatchObject({
      attemptId: attempt.id,
      studentId: c.student,
      exitCount: 1,
      awayMs: 4000,
    });

    const finished = next(teacher, 'attempt.finished');
    await as(c.student).post(`/attempts/${attempt.id}/completion`);
    expect(await finished).toMatchObject({
      attemptId: attempt.id,
      studentId: c.student,
      status: 'finished',
    });
  });

  it('mock_test: teacher receives each new anti-cheating event once (SRS-FUN-43)', async () => {
    const c = await course();
    const event = await createControlEvent(db, c.id, '2099-01-01');
    const sourceTestId = await createSourceTest(db, {
      courseId: c.id,
      controlEventId: event,
      uploadedBy: c.owner,
    });
    await db
      .insertInto('source_test_structure')
      .values({
        source_test_id: sourceTestId,
        topic_id: c.topicId,
        question_type: 'single',
        question_count: 1,
      })
      .execute();
    for (let i = 0; i < 2; i++)
      await createQuestion(db, c.id, c.owner, {
        topicId: c.topicId,
        status: 'approved',
        sourceTestId,
      });
    await db
      .insertInto('mock_tests')
      .values({ control_event_id: event, source_test_id: sourceTestId, published_by: c.owner })
      .execute();
    const teacher = await connected(c.owner);
    await join(teacher, { courseId: c.id });

    const started = next(teacher, 'attempt.started');
    const attempt = (
      await as(c.student).post('/attempts', {
        mode: 'mock_test',
        courseId: c.id,
        controlEventId: event,
      })
    ).body;
    expect(await started).toMatchObject({ attemptId: attempt.id, mode: 'mock_test' });

    const leave = {
      clientEventId: crypto.randomUUID(),
      type: 'app_background',
      occurredAt: '2026-12-11T09:20:00.000Z',
      durationMs: 7000,
    };
    const first = next(teacher, 'attempt.events');
    await as(c.student).post(`/attempts/${attempt.id}/events`, { events: [leave] });
    expect(await first).toMatchObject({
      attemptId: attempt.id,
      studentId: c.student,
      exitCount: 1,
      awayMs: 7000,
      events: [{ type: 'app_background', occurredAt: leave.occurredAt, durationMs: 7000 }],
    });

    // Повторна доставка: агрегат той самий, нових подій немає.
    const again = next(teacher, 'attempt.events');
    await as(c.student).post(`/attempts/${attempt.id}/events`, { events: [leave] });
    expect(await again).toMatchObject({ exitCount: 1, events: [], eventLimitReached: false });

    // Понад межу 2000 (SEC-06): поштучно — лише збережена подія, решта — тільки в лічильнику.
    await sql`
      INSERT INTO attempt_events (attempt_id, client_event_id, type, occurred_at)
      SELECT ${attempt.id}, gen_random_uuid(), 'screenshot', now() FROM generate_series(1, 1998)
    `.execute(db);
    const more = Array.from({ length: 3 }, () => ({
      ...leave,
      clientEventId: crypto.randomUUID(),
    }));
    const across = next(teacher, 'attempt.events');
    await as(c.student).post(`/attempts/${attempt.id}/events`, { events: more.slice(0, 2) });
    const update = await across;
    expect(update.events).toHaveLength(1);
    expect(update).toMatchObject({ exitCount: 3, eventLimitReached: true });
    const beyond = next(teacher, 'attempt.events');
    await as(c.student).post(`/attempts/${attempt.id}/events`, { events: more.slice(2) });
    expect(await beyond).toMatchObject({ exitCount: 4, awayMs: 28_000, events: [] });
  });

  it('removed co-instructor leaves the room; deleted course → the owner leaves too', async () => {
    const c = await course();
    const owner = await connected(c.owner);
    const co = await connected(c.co);
    await join(owner, { courseId: c.id });
    await join(co, { courseId: c.id });

    expect((await as(c.owner).del(`/courses/${c.id}/members/${c.co}`)).status).toBe(204);
    const ownerSees = next(owner, 'attempt.started');
    const coMute = silence(co, 'attempt.started');
    await as(c.student).post('/attempts', { mode: 'practice', courseId: c.id, topicId: c.topicId });
    await ownerSees;
    await coMute;
    expect(await join(co, { courseId: c.id })).toEqual({ ok: false, error: 'forbidden' });

    expect((await as(c.owner).del(`/courses/${c.id}`)).status).toBe(204);
    const rooms = await gateway.in(`course:${c.id}`).fetchSockets();
    expect(rooms).toEqual([]);
  });
});
