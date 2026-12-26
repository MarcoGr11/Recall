// Зріз 1 на справжніх PostgreSQL (роль recall_app, як Backend API) і Redis (лічильники лімітів):
// повний HTTP-конвеєр → AuthService → Pg*Repository. Ротація і reuse detection, одноразовість
// токенів, конкурентний refresh, відкликання сесій, події audit_log (VER-07, VER-08).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';

const EMAIL = 'o.koval@chnu.edu.ua';
const PASSWORD = 'Kv9#plume-river';
const NEW_PASSWORD = 'Tq4!north-cedar';

/** @type {import('kysely').Kysely<any>} */ let db; // recall_migrator: підготовка і перевірки
/** @type {import('kysely').Kysely<any>} */ let appDb; // recall_app: Backend API
/** @type {import('ioredis').Redis} */ let redis;
/** @type {import('express').Express} */ let app;
/** @type {{ to: string, subject: string, text: string }[]} */ let mails;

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
      mailSender: { send: async (m) => void mails.push(m) },
      logger,
      accessTokenIssuer: createTokenIssuer(TEST_ENV),
    },
    { ...TEST_CORE_CONFIG, publicBaseUrl: 'https://recall.local' },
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
  mails = [];
});

const api = () => request(app);
const post = (/** @type {string} */ path, /** @type {object} */ body) =>
  api().post(`/api/v1${path}`).send(body);
const bearer = (/** @type {string} */ t) => ({ Authorization: `Bearer ${t}` });

/** Токен з n-го листа (лист надсилається після відповіді). */
async function mailToken(/** @type {number} */ n, /** @type {string} */ path) {
  await vi.waitFor(() => expect(mails.length).toBeGreaterThanOrEqual(n));
  const m = new RegExp(`https://recall\\.local/${path}#token=([\\w-]{43})`).exec(mails[n - 1].text);
  if (!m) throw new Error(`no ${path} link in mail ${n}`);
  return m[1];
}

async function registerAndVerify(email = EMAIL, password = PASSWORD) {
  const n = mails.length + 1; // лист може надійти ще до відповіді supertest
  const reg = await post('/auth/register', {
    email,
    password,
    displayName: 'Олена Коваль',
    termsVersion: TERMS_VERSION,
  });
  expect(reg.status).toBe(202);
  expect(
    (await post('/auth/verify-email', { token: await mailToken(n, 'verify-email') })).status,
  ).toBe(204);
}

async function login(email = EMAIL, password = PASSWORD) {
  const res = await post('/auth/login', { email, password });
  expect(res.status).toBe(200);
  return /** @type {{ accessToken: string, refreshToken: string }} */ (res.body);
}

const user = () =>
  db.selectFrom('users').selectAll().where('email', '=', EMAIL).executeTakeFirstOrThrow();
const audit = (/** @type {string} */ action) =>
  db.selectFrom('audit_log').selectAll().where('action', '=', action).execute();

describe('registration and email verification (SRS-FUN-01)', () => {
  it('register → mail → verify → login → GET /me; Argon2id parameters in the hash', async () => {
    await registerAndVerify();
    const u = await user();
    expect(u.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(u.terms_version).toBe(TERMS_VERSION);
    expect(u.terms_accepted_at).toBeInstanceOf(Date);
    const { accessToken } = await login();
    const me = await api().get('/api/v1/me').set(bearer(accessToken));
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({
      email: EMAIL,
      emailVerified: true,
      termsVersion: TERMS_VERSION,
    });
  });

  it('login before verification: right password → 403, wrong → 401', async () => {
    await post('/auth/register', {
      email: EMAIL,
      password: PASSWORD,
      displayName: 'A',
      termsVersion: TERMS_VERSION,
    });
    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).body.type).toBe(
      '/problems/email-not-verified',
    );
    expect((await post('/auth/login', { email: EMAIL, password: 'wrong-pass-1' })).status).toBe(
      401,
    );
  });

  it('existing address → 202, account unchanged, «already exists» mail', async () => {
    await registerAndVerify();
    const before = await user();
    const again = await post('/auth/register', {
      email: EMAIL.toUpperCase(),
      password: 'Another#pass-77',
      displayName: 'Інше ім’я',
      termsVersion: TERMS_VERSION,
    });
    expect(again.status).toBe(202);
    await vi.waitFor(() => expect(mails).toHaveLength(2));
    expect(mails[1].subject).toBe('Recall: обліковий запис уже існує');
    expect(mails[1].text).toContain('Якщо це були не ви — проігноруйте цей лист.');
    expect(await user()).toEqual(before);
  });

  it('verification token is single-use and expires after 24 h', async () => {
    await post('/auth/register', {
      email: EMAIL,
      password: PASSWORD,
      displayName: 'A',
      termsVersion: TERMS_VERSION,
    });
    const token = await mailToken(1, 'verify-email');
    expect((await post('/auth/verify-email', { token })).status).toBe(204);
    const reuse = await post('/auth/verify-email', { token });
    expect(reuse.status).toBe(400);
    expect(reuse.body.type).toBe('/problems/invalid-token');

    // Повторний лист для непідтвердженої адреси анулює попередній токен; прострочений → 400.
    await db.updateTable('users').set({ email_verified_at: null }).execute();
    expect((await post('/auth/verify-email/resend', { email: EMAIL })).status).toBe(202);
    const first = await mailToken(2, 'verify-email');
    await post('/auth/verify-email/resend', { email: EMAIL });
    const second = await mailToken(3, 'verify-email');
    expect((await post('/auth/verify-email', { token: first })).status).toBe(400);
    await db
      .updateTable('email_verification_tokens')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .execute();
    expect((await post('/auth/verify-email', { token: second })).status).toBe(400);
    const stored = await db.selectFrom('email_verification_tokens').select('token_hash').execute();
    expect(stored.every((r) => r.token_hash.length === 32)).toBe(true);
  });

  it('6th registration of one address per hour → 429 and no 6th mail', async () => {
    await registerAndVerify();
    for (let i = 0; i < 4; i++)
      expect(
        (
          await post('/auth/register', {
            email: EMAIL,
            password: PASSWORD,
            displayName: 'A',
            termsVersion: TERMS_VERSION,
          })
        ).status,
      ).toBe(202);
    const sixth = await post('/auth/register', {
      email: EMAIL,
      password: PASSWORD,
      displayName: 'A',
      termsVersion: TERMS_VERSION,
    });
    expect(sixth.status).toBe(429);
    await new Promise((r) => setTimeout(r, 50));
    expect(mails).toHaveLength(5);
  });
});

describe('refresh rotation and reuse detection (SRS-NFR-SEC-02)', () => {
  it('rotates; reusing the old token → 401 refresh-token-reused, family revoked, audit', async () => {
    await registerAndVerify();
    const first = await login();
    const rotated = await post('/auth/refresh', { refreshToken: first.refreshToken });
    expect(rotated.status).toBe(200);
    expect(rotated.body.refreshToken).not.toBe(first.refreshToken);

    const tokens = await db
      .selectFrom('refresh_tokens')
      .selectAll()
      .orderBy('created_at')
      .execute();
    expect(tokens).toHaveLength(2);
    expect(tokens[1].expires_at).toEqual(tokens[0].expires_at); // ротація строк не подовжує
    expect(tokens[0].replaced_by).toBe(tokens[1].id);

    const reuse = await post('/auth/refresh', { refreshToken: first.refreshToken });
    expect(reuse.status).toBe(401);
    expect(reuse.body.type).toBe('/problems/refresh-token-reused');
    const after = await post('/auth/refresh', { refreshToken: rotated.body.refreshToken });
    expect(after.status).toBe(401);
    expect(after.body.type).toBe('/problems/unauthorized');
    const events = await audit('token_reuse');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entity: 'user', entity_id: (await user()).id });
    expect(JSON.stringify(events[0].meta)).not.toContain(first.refreshToken);
  });

  it('concurrent refresh with one token creates no second branch (SELECT … FOR UPDATE)', async () => {
    await registerAndVerify();
    const { refreshToken } = await login();
    const results = await Promise.all([
      post('/auth/refresh', { refreshToken }),
      post('/auth/refresh', { refreshToken }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(results.find((r) => r.status === 401)?.body.type).toBe('/problems/refresh-token-reused');
    const tokens = await db.selectFrom('refresh_tokens').selectAll().execute();
    expect(tokens).toHaveLength(2); // вихідний і рівно один наступник
    expect(tokens.every((t) => t.revoked_at)).toBe(true); // повтор відкликав сімейство
  });

  it('expired family → 401; a session is limited to 30 days from login', async () => {
    await registerAndVerify();
    const { refreshToken } = await login();
    await db
      .updateTable('refresh_tokens')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .execute();
    expect((await post('/auth/refresh', { refreshToken })).status).toBe(401);
  });

  it('logout revokes the family only; unknown token → 204 as well (SRS-FUN-53)', async () => {
    await registerAndVerify();
    const a = await login();
    const b = await login(); // друга сесія (інший пристрій)
    const out = await api()
      .post('/api/v1/auth/logout')
      .set(bearer(a.accessToken))
      .send({ refreshToken: a.refreshToken });
    expect(out.status).toBe(204);
    expect((await post('/auth/refresh', { refreshToken: a.refreshToken })).status).toBe(401);
    expect((await post('/auth/refresh', { refreshToken: b.refreshToken })).status).toBe(200);
    const unknown = await api()
      .post('/api/v1/auth/logout')
      .set(bearer(b.accessToken))
      .send({ refreshToken: 'A'.repeat(43) });
    expect(unknown.status).toBe(204);
  });
});

describe('password reset (SRS-FUN-55, UC-03)', () => {
  it('unknown or unverified address → 202 without mail', async () => {
    expect(
      (await post('/auth/password-reset/request', { email: 'nobody@chnu.edu.ua' })).status,
    ).toBe(202);
    expect((await post('/auth/password-reset/request', { email: 'x@gmail.com' })).status).toBe(202);
    await new Promise((r) => setTimeout(r, 50));
    expect(mails).toHaveLength(0);
  });

  it('confirm: new password, single-use token, all sessions revoked, audit password_reset', async () => {
    await registerAndVerify();
    const session = await login();
    await post('/auth/password-reset/request', { email: EMAIL });
    const token = await mailToken(2, 'reset-password');

    const common = await post('/auth/password-reset/confirm', { token, newPassword: 'qwertyuiop' });
    expect(common.status).toBe(422);
    expect(common.body.type).toBe('/problems/password-too-common');

    expect(
      (await post('/auth/password-reset/confirm', { token, newPassword: NEW_PASSWORD })).status,
    ).toBe(204);
    expect(
      (await post('/auth/password-reset/confirm', { token, newPassword: NEW_PASSWORD })).body.type,
    ).toBe('/problems/invalid-token');
    expect((await post('/auth/refresh', { refreshToken: session.refreshToken })).status).toBe(401);
    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(401);
    await login(EMAIL, NEW_PASSWORD);
    expect(await audit('password_reset')).toHaveLength(1);
  });

  it('a new request invalidates the previous token; expired token → 400', async () => {
    await registerAndVerify();
    await post('/auth/password-reset/request', { email: EMAIL });
    const old = await mailToken(2, 'reset-password');
    await post('/auth/password-reset/request', { email: EMAIL });
    const fresh = await mailToken(3, 'reset-password');
    expect(
      (await post('/auth/password-reset/confirm', { token: old, newPassword: NEW_PASSWORD }))
        .status,
    ).toBe(400);
    await db
      .updateTable('password_reset_tokens')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .execute();
    expect(
      (await post('/auth/password-reset/confirm', { token: fresh, newPassword: NEW_PASSWORD }))
        .status,
    ).toBe(400);
  });

  it('repeated registration keeps earlier reset links; a used link cancels the others (BR-18)', async () => {
    await registerAndVerify();
    await post('/auth/password-reset/request', { email: EMAIL });
    const own = await mailToken(2, 'reset-password');
    await post('/auth/register', {
      email: EMAIL,
      password: 'Stranger#pass-55',
      displayName: 'Хтось',
      termsVersion: TERMS_VERSION,
    });
    const fromRegistration = await mailToken(3, 'reset-password');
    const confirm = (/** @type {string} */ token) =>
      post('/auth/password-reset/confirm', { token, newPassword: NEW_PASSWORD });
    expect((await confirm(own)).status).toBe(204);
    expect((await confirm(fromRegistration)).body.type).toBe('/problems/invalid-token');
  });

  it('concurrent confirms with one token: exactly one succeeds (EF-03B)', async () => {
    await registerAndVerify();
    await post('/auth/password-reset/request', { email: EMAIL });
    const token = await mailToken(2, 'reset-password');
    const results = await Promise.all([
      post('/auth/password-reset/confirm', { token, newPassword: NEW_PASSWORD }),
      post('/auth/password-reset/confirm', { token, newPassword: 'Other#pass-9876' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
    expect(await audit('password_reset')).toHaveLength(1);
  });
});

describe('Argon2id rehash, failed-login limit in Redis, terms, deleted account', () => {
  it('login rehashes a hash with outdated parameters (SRS-NFR-SEC-03)', async () => {
    await registerAndVerify();
    const { argon2Sync } = await import('node:crypto');
    const nonce = Buffer.alloc(16, 1);
    const key = argon2Sync('argon2id', {
      message: PASSWORD,
      nonce,
      parallelism: 1,
      tagLength: 32,
      memory: 8192,
      passes: 1,
    });
    const b64 = (/** @type {Buffer} */ b) => b.toString('base64').replace(/=+$/, '');
    const outdated = `$argon2id$v=19$m=8192,t=1,p=1$${b64(nonce)}$${b64(key)}`;
    await db.updateTable('users').set({ password_hash: outdated }).execute();
    await login();
    expect((await user()).password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  });

  it('6th failed login from one «email + IP» → 429 with Redis counters', async () => {
    await registerAndVerify();
    for (let i = 0; i < 5; i++)
      expect((await post('/auth/login', { email: EMAIL, password: 'wrong-pass-1' })).status).toBe(
        401,
      );
    const blocked = await post('/auth/login', { email: EMAIL, password: PASSWORD });
    expect(blocked.status).toBe(429);
    expect(await redis.keys('rl:login-fail-ip-email:*')).toHaveLength(1);
    expect((await redis.keys('rl:*')).join()).not.toContain(EMAIL); // ключ — хеш адреси
  });

  it('newer terms version → 403 except GET /me, PUT terms, logout; acceptance unlocks', async () => {
    await registerAndVerify();
    await db.updateTable('users').set({ terms_version: '2025-01' }).execute();
    const { accessToken } = await login(); // токен з попередньою версією умов
    const courses = await api().get('/api/v1/courses').set(bearer(accessToken));
    expect(courses.body.type).toBe('/problems/terms-not-accepted');
    const me = await api().get('/api/v1/me').set(bearer(accessToken));
    expect(me.body).toMatchObject({ termsVersion: '2025-01', currentTermsVersion: TERMS_VERSION });
    const wrong = await api()
      .put('/api/v1/me/terms-acceptance')
      .set(bearer(accessToken))
      .send({ termsVersion: '2099-01' });
    expect(wrong.body.type).toBe('/problems/terms-version-mismatch');
    const ok = await api()
      .put('/api/v1/me/terms-acceptance')
      .set(bearer(accessToken))
      .send({ termsVersion: TERMS_VERSION });
    expect(ok.status).toBe(200);
    expect(ok.body.termsVersion).toBe(TERMS_VERSION);
    expect((await api().get('/api/v1/courses').set(bearer(accessToken))).status).not.toBe(403);
  });

  it('deleted account with a valid access token → 401; cannot log in or refresh', async () => {
    await registerAndVerify();
    const { accessToken, refreshToken } = await login();
    await db.updateTable('users').set({ deleted_at: new Date() }).execute();
    expect((await api().get('/api/v1/me').set(bearer(accessToken))).status).toBe(401);
    expect((await post('/auth/refresh', { refreshToken })).status).toBe(401);
    expect((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(401);
  });
});
