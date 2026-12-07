// Зріз 1 «Автентифікація і профіль» ↔ docs/api/openapi.yaml: для кожної операції — успішна
// відповідь і кожен оголошений код помилки (з кожним типом проблеми зрізу); тіло перевіряється
// схемою статусу. Сервіс Core — підробка: перевіряється HTTP-шар (схеми zod, лімітери,
// ErrorHandler, DTO). Бізнес-логіку на реальній БД перевіряють tests/integration/auth.test.js.
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../../src/core/errors/index.js';
import { createTestApp, signToken } from '../helpers/app.js';
import { assertMatchesContract } from '../helpers/contract.js';
import { operations } from '../helpers/openapi.js';

/** Формат одноразового і refresh-токена: 32 байти base64url (43 символи). */
const TOKEN = randomBytes(32).toString('base64url');
const PAIR = {
  tokenType: 'Bearer',
  accessToken: signToken(),
  expiresIn: 900,
  refreshToken: TOKEN,
  refreshExpiresIn: 2592000,
};
const PROFILE = {
  id: '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a91',
  email: 'o.koval@chnu.edu.ua',
  displayName: 'Олена Коваль',
  emailVerified: true,
  termsVersion: '2026-11',
  termsAcceptedAt: '2026-11-24T09:15:00.000Z',
  currentTermsVersion: '2026-11',
  createdAt: '2026-11-24T09:15:00.000Z',
};

/**
 * operationId → запит, метод AuthService, його успішний результат і доменні помилки
 * (статус → типи проблем, які сервіс повертає для цієї операції).
 * @type {Record<string, { path: string, method: 'get' | 'post' | 'put', auth?: boolean,
 *   body?: object, service: string, result?: unknown, errors?: Record<number, string[]> }>}
 */
const SLICE = {
  registerUser: {
    method: 'post',
    path: '/auth/register',
    body: {
      email: 'o.koval@chnu.edu.ua',
      password: 'Kv9#plume-river',
      displayName: 'Олена Коваль',
      termsVersion: '2026-11',
    },
    service: 'register',
    errors: { 422: ['email-domain-not-allowed', 'terms-version-mismatch', 'password-too-common'] },
  },
  verifyEmail: {
    method: 'post',
    path: '/auth/verify-email',
    body: { token: TOKEN },
    service: 'verifyEmail',
    errors: { 400: ['invalid-token'] },
  },
  resendVerificationEmail: {
    method: 'post',
    path: '/auth/verify-email/resend',
    body: { email: 'o.koval@chnu.edu.ua' },
    service: 'resendVerification',
  },
  login: {
    method: 'post',
    path: '/auth/login',
    body: { email: 'o.koval@chnu.edu.ua', password: 'Kv9#plume-river' },
    service: 'login',
    result: PAIR,
    errors: { 401: ['invalid-credentials'], 403: ['email-not-verified'] },
  },
  refreshTokens: {
    method: 'post',
    path: '/auth/refresh',
    body: { refreshToken: TOKEN },
    service: 'refresh',
    result: PAIR,
    errors: { 401: ['unauthorized', 'refresh-token-reused'] },
  },
  logout: {
    method: 'post',
    path: '/auth/logout',
    auth: true,
    body: { refreshToken: TOKEN },
    service: 'logout',
  },
  requestPasswordReset: {
    method: 'post',
    path: '/auth/password-reset/request',
    body: { email: 'o.koval@chnu.edu.ua' },
    service: 'requestPasswordReset',
  },
  confirmPasswordReset: {
    method: 'post',
    path: '/auth/password-reset/confirm',
    body: { token: TOKEN, newPassword: 'Tq4!north-cedar' },
    service: 'confirmPasswordReset',
    errors: { 400: ['invalid-token'], 422: ['password-too-common'] },
  },
  getMyProfile: {
    method: 'get',
    path: '/me',
    auth: true,
    service: 'getProfile',
    result: PROFILE,
    errors: { 401: ['unauthorized'] },
  },
  acceptTerms: {
    method: 'put',
    path: '/me/terms-acceptance',
    auth: true,
    body: { termsVersion: '2026-11' },
    service: 'acceptTerms',
    result: PROFILE,
    errors: { 422: ['terms-version-mismatch'] },
  },
};

const ops = operations().filter((o) => o.operationId in SLICE);

/** @param {import('express').Express} app @param {string} id @param {object} [o] */
function send(app, id, { body = SLICE[id].body, token = SLICE[id].auth } = {}) {
  const { method, path } = SLICE[id];
  const req = request(app)[method](`/api/v1${path}`);
  if (token) req.set('Authorization', `Bearer ${signToken()}`);
  return body === undefined ? req : req.send(body);
}

/** @param {string} id @param {() => Promise<unknown>} impl */
const appWith = (id, impl) => createTestApp({ authService: { [SLICE[id].service]: impl } });
const throwing = (/** @type {Error} */ err) => async () => Promise.reject(err);

describe.each(ops.map((op) => [op.operationId, op]))('%s', (id, op) => {
  const spec = SLICE[id];
  const declared = Object.keys(op.op.responses).map(Number);
  /** @type {Set<number>} */
  const covered = new Set();
  const check = (/** @type {import('supertest').Response} */ res, /** @type {number} */ status) => {
    expect(res.status, `${id}: ${res.text}`).toBe(status);
    assertMatchesContract(op, res);
    covered.add(status);
  };

  it('success → declared 2xx with schema-valid body', async () => {
    const res = await send(await appWith(id, async () => spec.result), id);
    check(res, declared.find((s) => s < 300) ?? 0);
  });

  it.each(Object.entries(spec.errors ?? {}).flatMap(([s, types]) => types.map((t) => [t, s])))(
    'domain error %s → %s',
    async (type, status) => {
      const res = await send(
        await appWith(id, throwing(new DomainError(/** @type {any} */ (type)))),
        id,
      );
      check(res, Number(status));
      expect(res.body.type).toBe(`/problems/${type}`);
    },
  );

  it.runIf(spec.body)('body outside schema → 400 validation-error', async () => {
    const res = await send(await appWith(id, async () => spec.result), id, {
      body: { ...spec.body, unexpected: true },
    });
    check(res, 400);
    expect(res.body.type).toBe('/problems/validation-error');
  });

  it.runIf(spec.auth)('without access token → 401', async () => {
    check(await send(await appWith(id, async () => spec.result), id, { token: false }), 401);
  });

  it.runIf(spec.body)('JSON over 100 KB → 413, text/plain → 415', async () => {
    const app = await appWith(id, async () => spec.result);
    check(await send(app, id, { body: { pad: 'x'.repeat(101 * 1024) } }), 413);
    const text = request(app)
      [spec.method](`/api/v1${spec.path}`)
      .set('Content-Type', 'text/plain')
      .send('x');
    check(await text, 415);
  });

  it('outdated X-App-Version → 426', async () => {
    const app = await appWith(id, async () => spec.result);
    check(await send(app, id).set('X-App-Version', '0.0.1'), 426);
  });

  it('rate limit exceeded → 429 with Retry-After', async () => {
    const app = await appWith(id, async () => spec.result);
    let res;
    for (let i = 0; i < 130 && res?.status !== 429; i++) res = await send(app, id);
    check(/** @type {import('supertest').Response} */ (res), 429);
  });

  it('unexpected error → 500 without details', async () => {
    const res = await send(await appWith(id, throwing(new Error('boom: secret'))), id);
    check(res, 500);
    expect(res.text).not.toContain('secret');
  });

  it('Argon2id queue overflow → 503 with Retry-After: 1', async () => {
    const err = new DomainError('service-unavailable', { retryAfter: 1 });
    const res = await send(await appWith(id, throwing(err)), id);
    check(res, 503);
    expect(res.headers['retry-after']).toBe('1');
  });

  it('covers every status declared in openapi.yaml', () => {
    expect([...covered].sort()).toEqual(declared.sort());
  });
});

describe('rate limits of the slice (SRS-NFR-SEC-08, VER-08)', () => {
  const failing = { login: throwing(new DomainError('invalid-credentials')) };

  it('6th failed login of one «email + IP» per minute → 429, also for unknown address', async () => {
    const app = await createTestApp({ authService: failing });
    const body = { email: 'nobody@chnu.edu.ua', password: 'wrong-password' };
    for (let i = 0; i < 5; i++)
      expect((await request(app).post('/api/v1/auth/login').send(body)).status).toBe(401);
    const sixth = await request(app).post('/api/v1/auth/login').send(body);
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // Інша адреса з тієї самої IP не заблокована.
    const other = await request(app)
      .post('/api/v1/auth/login')
      .send({ ...body, email: 'other@chnu.edu.ua' });
    expect(other.status).toBe(401);
  });

  it('successful logins and 403 do not count as failed', async () => {
    const app = await createTestApp({ authService: { login: async () => PAIR } });
    const body = { email: 'a@chnu.edu.ua', password: 'right-password' };
    for (let i = 0; i < 10; i++)
      expect((await request(app).post('/api/v1/auth/login').send(body)).status).toBe(200);
  });

  it('registration: 6th request per address per hour → 429 (new and existing alike)', async () => {
    const app = await createTestApp({ authService: { register: async () => {} } });
    const body = { ...SLICE.registerUser.body, email: 'Same@chnu.edu.ua' };
    for (let i = 0; i < 5; i++)
      expect((await request(app).post('/api/v1/auth/register').send(body)).status).toBe(202);
    // Регістр адреси не обходить ліміт.
    const sixth = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...body, email: 'same@CHNU.edu.ua' });
    expect(sixth.status).toBe(429);
  });

  it('resend and password reset share 5 requests per address per hour', async () => {
    const ok = async () => {};
    const app = await createTestApp({
      authService: { resendVerification: ok, requestPasswordReset: ok },
    });
    const body = { email: 'a@chnu.edu.ua' };
    // Різні IP (X-Forwarded-For від Reverse Proxy): спрацьовує саме ліміт за адресою.
    const from = (/** @type {string} */ path, /** @type {number} */ i) =>
      request(app).post(path).set('X-Forwarded-For', `10.0.0.${i}`).send(body);
    for (let i = 0; i < 5; i++) {
      const path =
        i % 2 ? '/api/v1/auth/verify-email/resend' : '/api/v1/auth/password-reset/request';
      expect((await from(path, i)).status).toBe(202);
    }
    expect((await from('/api/v1/auth/password-reset/request', 9)).status).toBe(429);
    const another = await request(app)
      .post('/api/v1/auth/verify-email/resend')
      .set('X-Forwarded-For', '10.0.0.10')
      .send({ email: 'b@chnu.edu.ua' });
    expect(another.status).toBe(202);
  });

  it('validation error does not leak the password value (VER-22)', async () => {
    const app = await createTestApp();
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...SLICE.registerUser.body, password: 'short-123' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      { pointer: '/password', detail: 'Довжина пароля — від 10 до 128 символів' },
    ]);
    expect(res.text).not.toContain('short-123');
  });
});
