// Анулювання сесій і ліміт повторної автентифікації на справжніх PostgreSQL, Redis і Socket.io
// (рев'ю 11.12.2026: BR-16, BR-15): вихід, скидання пароля і видалення облікового запису одразу
// припиняють дію access-токена і з'єднань; невірний пароль рахується лічильниками входу.
import { createServer } from 'node:http';
import { io as connectClient } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { hashPassword } from '../../src/core/modules/identity/index.js';
import { createApp } from '../../src/inbound/http/app.js';
import {
  createTokenIssuer,
  createTokenVerifier,
} from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createCourseRooms } from '../../src/inbound/socket/courseRooms.js';
import { attachProgressGateway } from '../../src/inbound/socket/progressGateway.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { RedisSessionRevocations } from '../../src/outbound/session/redisSessionRevocations.js';
import { TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import {
  connect,
  createCourse,
  createUser,
  freshSchema,
  TEST_REDIS_URL,
  truncateAll,
} from '../helpers/db.js';

const PASSWORD = 'Kv9#plume-river';
const NEW_PASSWORD = 'Tq4!north-cedar';
const WRONG = 'wrong-password';

/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {import('ioredis').Redis} */ let redis;
/** @type {{ server: import('node:http').Server, io: import('socket.io').Server, url: string }} */
let main;
/** @type {{ text: string }[]} */ let mails;
/** @type {import('socket.io-client').Socket[]} */ const clients = [];
let passwordHash = '';
/** @type {{ id: string, email: string }} */ let user;

/** Окремий екземпляр Backend API зі своєю пам'яттю процесу. */
async function startApi() {
  const tm = new PgTransactionManager(appDb);
  const logger = createLogger({ name: 'test', level: 'silent' });
  const courseRooms = createCourseRooms();
  const core = createCore(
    {
      ...fakeAdapters(),
      transactionManager: tm,
      ...createRepositories(tm),
      mailSender: { send: async (m) => void mails.push(m) },
      logger,
      courseRooms,
      accessTokenIssuer: createTokenIssuer(TEST_ENV),
      sessionRevocations: new RedisSessionRevocations(redis, logger),
    },
    { ...TEST_CORE_CONFIG, publicBaseUrl: 'https://recall.local' },
  );
  const verifyToken = createTokenVerifier(/** @type {any} */ (TEST_ENV));
  const server = createServer(
    await createApp({
      core,
      logger,
      verifyToken,
      limiters: createRateLimiters(redis),
      minAppVersion: '1.0.0',
    }),
  );
  const io = attachProgressGateway(server, { core, verifyToken, logger });
  courseRooms.bind(io);
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { server, io, url: `http://127.0.0.1:${port}` };
}

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  redis = createRedis(TEST_REDIS_URL, () => {});
  passwordHash = await hashPassword(PASSWORD);
  main = await startApi();
});
afterAll(async () => {
  await new Promise((r) => main.io.close(() => r(null)));
  await redis.quit();
  await Promise.all([appDb.destroy(), db.destroy()]);
});
beforeEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await truncateAll(db);
  await redis.flushdb();
  mails = [];
  user = await createUser(db, { password_hash: passwordHash, email_verified_at: new Date() });
});

const post = (
  /** @type {string} */ path,
  /** @type {object} */ body,
  /** @type {string} */ token = '',
) =>
  request(main.server)
    .post(`/api/v1${path}`)
    .set(token ? { Authorization: `Bearer ${token}` } : {})
    .send(body);
const me = (/** @type {string} */ token, server = main.server) =>
  request(server).get('/api/v1/me').set('Authorization', `Bearer ${token}`);

async function login(password = PASSWORD) {
  const res = await post('/auth/login', { email: user.email, password });
  expect(res.status, res.text).toBe(200);
  return /** @type {{ accessToken: string, refreshToken: string }} */ (res.body);
}

/** @param {string} token @param {string} [url] */
async function socket(token, url = main.url) {
  const s = connectClient(url, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
  });
  clients.push(s);
  const state = { expired: false, socket: s };
  s.on('auth.expired', () => (state.expired = true));
  await new Promise((resolve, reject) => {
    s.once('connect', () => resolve(null));
    s.once('connect_error', reject);
  });
  return state;
}
/** З'єднання отримало auth.expired і розірвано. @param {Awaited<ReturnType<typeof socket>>} s */
const closed = (s) =>
  vi.waitFor(() => expect([s.expired, s.socket.connected]).toEqual([true, false]), 2000);

async function resetToken() {
  await post('/auth/password-reset/request', { email: user.email });
  await vi.waitFor(() => expect(mails).toHaveLength(1));
  return /** @type {RegExpExecArray} */ (/#token=([\w-]{43})/.exec(mails[0].text))[1];
}

describe('immediate session revocation (BR-16, SRS-NFR-SEC-01)', () => {
  it('logout: old access token → 401 at once, sockets closed; other session continues', async () => {
    const a = await login();
    const b = await login(); // інший пристрій
    const [socketA, socketB] = [await socket(a.accessToken), await socket(b.accessToken)];
    expect((await me(a.accessToken)).status).toBe(200);

    const out = await post('/auth/logout', { refreshToken: a.refreshToken }, a.accessToken);
    expect(out.status).toBe(204);

    const res = await me(a.accessToken);
    expect(res.status).toBe(401);
    expect(res.body.type).toBe('/problems/unauthorized');
    await closed(socketA);
    await expect(socket(a.accessToken)).rejects.toThrow('unauthorized');

    expect((await me(b.accessToken)).status).toBe(200);
    expect(socketB.socket.connected).toBe(true);
    expect((await post('/auth/refresh', { refreshToken: b.refreshToken })).status).toBe(200);
  });

  it('logout with an unknown refresh token still ends the current session', async () => {
    const a = await login();
    const out = await post('/auth/logout', { refreshToken: 'A'.repeat(43) }, a.accessToken);
    expect(out.status).toBe(204);
    expect((await me(a.accessToken)).status).toBe(401);
    expect((await post('/auth/refresh', { refreshToken: a.refreshToken })).status).toBe(401);
  });

  it('password reset: tokens and sockets of all sessions end; a new login works at once', async () => {
    const [a, b] = [await login(), await login()];
    const sockets = [await socket(a.accessToken), await socket(b.accessToken)];
    const token = await resetToken();
    const res = await post('/auth/password-reset/confirm', { token, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(204);
    const fresh = await login(NEW_PASSWORD);
    expect((await me(a.accessToken)).status).toBe(401);
    expect((await me(b.accessToken)).status).toBe(401);
    expect((await me(fresh.accessToken)).status).toBe(200);
    for (const s of sockets) await closed(s);
  });

  it('refresh token reuse: access tokens and sockets of that session end, others continue', async () => {
    const a = await login();
    const b = await login(); // інший пристрій
    const rotated = await post('/auth/refresh', { refreshToken: a.refreshToken });
    expect(rotated.status).toBe(200);
    const [socketA, socketB] = [
      await socket(rotated.body.accessToken),
      await socket(b.accessToken),
    ];

    const reuse = await post('/auth/refresh', { refreshToken: a.refreshToken });
    expect(reuse.status).toBe(401);
    expect(reuse.body.type).toBe('/problems/refresh-token-reused');

    expect((await me(a.accessToken)).status).toBe(401);
    expect((await me(rotated.body.accessToken)).status).toBe(401);
    await closed(socketA);
    expect((await me(b.accessToken)).status).toBe(200);
    expect(socketB.socket.connected).toBe(true);
  });

  it('account deletion: sockets are closed, handshake with the old token is refused', async () => {
    const a = await login();
    const s = await socket(a.accessToken);
    expect((await post('/me/deletion', { password: PASSWORD }, a.accessToken)).status).toBe(204);
    expect((await me(a.accessToken)).status).toBe(401);
    await closed(s);
    await expect(socket(a.accessToken)).rejects.toThrow('unauthorized');
  });

  it('marks are in Redis: a restarted API rejects the token; client event closes the socket', async () => {
    const a = await login();
    const second = await startApi();
    const s = await socket(a.accessToken, second.url);
    await post('/auth/logout', { refreshToken: a.refreshToken }, a.accessToken);
    // Другий екземпляр не отримав команди розриву: з'єднання закриває перевірка на події клієнта.
    expect((await me(a.accessToken, second.server)).status).toBe(401);
    s.socket.emit('course.join', { courseId: user.id });
    await closed(s);
    const ttl = await redis.ttl((await redis.keys('revoked:session:*'))[0]);
    expect(ttl).toBeGreaterThan(930);
    await new Promise((r) => second.io.close(() => r(null)));
  });
});

describe('wrong password on re-authentication shares the login limit (BR-15, SRS-NFR-SEC-08)', () => {
  /** @param {import('supertest').Response} res */
  const expectLimited = (res) => {
    expect(res.status).toBe(429);
    expect(res.body.type).toBe('/problems/rate-limited');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  };

  it('/me/deletion and ownership-transfer: the 6th attempt → 429, correct password as well', async () => {
    const { accessToken } = await login();
    const course = await createCourse(db, user.id);
    const transfer = (/** @type {string} */ password) =>
      post(
        `/courses/${course.id}/ownership-transfer`,
        { newOwnerId: user.id, password },
        accessToken,
      );
    for (let i = 0; i < 3; i++)
      expect((await post('/me/deletion', { password: WRONG }, accessToken)).status).toBe(403);
    for (let i = 0; i < 2; i++) expect((await transfer(WRONG)).status).toBe(403);
    expectLimited(await post('/me/deletion', { password: PASSWORD }, accessToken));
    expectLimited(await transfer(PASSWORD));
    // Спільний лічильник: вхід з тієї самої адреси теж обмежено.
    expectLimited(await post('/auth/login', { email: user.email, password: PASSWORD }));
    expect((await me(accessToken)).status).toBe(200); // інші операції доступні
  });

  it('failed logins count too; 409 with the correct password does not', async () => {
    const { accessToken } = await login();
    await createCourse(db, user.id);
    for (let i = 0; i < 7; i++)
      expect((await post('/me/deletion', { password: PASSWORD }, accessToken)).status).toBe(409);
    for (let i = 0; i < 5; i++)
      await post('/auth/login', { email: user.email.toUpperCase(), password: WRONG });
    expectLimited(await post('/me/deletion', { password: WRONG }, accessToken));
  });
});
