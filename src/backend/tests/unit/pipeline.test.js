// HTTP-конвеєр рис. 2.3 з підробками Core: коди відповідей і формат RFC 9457.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { COURSE_ID, createTestApp, signToken } from '../helpers/app.js';

const auth = () => ({ Authorization: `Bearer ${signToken()}` });

describe('HTTP pipeline', () => {
  it('GET /health → 200 with queue status, 503 when PostgreSQL is down', async () => {
    const ok = await request(await createTestApp()).get('/health');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ status: 'ok', db: 'up', queue: 'up' });
    const down = await request(await createTestApp({ health: { db: 'down', queue: 'up' } })).get(
      '/health',
    );
    expect(down.status).toBe(503);
  });

  it('protected route without token → 401 problem+json with requestId', async () => {
    const res = await request(await createTestApp()).get('/api/v1/me');
    expect(res.status).toBe(401);
    expect(res.type).toBe('application/problem+json');
    expect(res.body).toMatchObject({
      type: '/problems/unauthorized',
      status: 401,
      instance: '/api/v1/me',
    });
    expect(res.body.requestId).toBeTruthy();
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('rejects tokens with another algorithm or audience', async () => {
    const app = await createTestApp();
    for (const token of [
      signToken({}, { audience: 'other' }),
      signToken({}, { algorithm: 'HS512' }),
    ]) {
      const res = await request(app).get('/api/v1/me').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(401);
    }
  });

  it('authenticated route → 501 not-implemented', async () => {
    const res = await request(await createTestApp())
      .post(`/api/v1/courses/${COURSE_ID}/copies`)
      .set(auth())
      .send({ title: 'Бази даних 2027' });
    expect(res.status).toBe(501);
    expect(res.body.type).toBe('/problems/not-implemented');
  });

  it('public route reaches its controller without token', async () => {
    const app = await createTestApp({
      authService: { requestPasswordReset: async () => {} },
    });
    const res = await request(app)
      .post('/api/v1/auth/password-reset/request')
      .send({ email: 'a@chnu.edu.ua' });
    expect(res.status).toBe(202);
  });

  it('CourseRoleGuard: role outside x-roles → 403, invalid courseId → 400', async () => {
    const student = await createTestApp({ role: 'student' });
    const forbidden = await request(student)
      .patch(`/api/v1/courses/${COURSE_ID}`)
      .set(auth())
      .send({ title: 't' });
    expect(forbidden.status).toBe(403);
    const bad = await request(student).get('/api/v1/courses/not-a-uuid').set(auth());
    expect(bad.status).toBe(400);
    expect(bad.body.errors).toEqual([{ pointer: '/params/courseId', detail: 'Очікується UUID' }]);
  });

  it('non-course path params are validated as UUID → 400', async () => {
    const res = await request(await createTestApp())
      .get('/api/v1/attempts/123')
      .set(auth());
    expect(res.status).toBe(400);
    expect(res.body.errors[0].pointer).toBe('/params/attemptId');
  });

  it('terms not accepted → 403 except GET /me', async () => {
    const { DomainError } = await import('../../src/core/errors/index.js');
    const ok = async () => ({});
    const app = await createTestApp({
      terms: async () => {
        throw new DomainError('terms-not-accepted');
      },
      authService: { getProfile: ok, acceptTerms: ok, logout: ok, refresh: ok },
    });
    expect((await request(app).get('/api/v1/courses').set(auth())).status).toBe(403);
    // Винятки SRS-FUN-82 (опис openapi.yaml): профіль, прийняття умов, вихід; refresh — публічний.
    const excluded = [
      request(app).get('/api/v1/me').set(auth()),
      request(app).put('/api/v1/me/terms-acceptance').set(auth()).send({ termsVersion: '1' }),
      request(app)
        .post('/api/v1/auth/logout')
        .set(auth())
        .send({ refreshToken: 'x'.repeat(43) }),
      request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: 'x'.repeat(43) }),
    ];
    for (const res of await Promise.all(excluded)) expect([200, 204]).toContain(res.status);
  });

  it('X-App-Version below MIN_APP_VERSION → 426; absent header passes', async () => {
    const app = await createTestApp({ minAppVersion: '1.2.0' });
    expect((await request(app).get('/api/v1/me').set('X-App-Version', '1.1.9')).status).toBe(426);
    expect((await request(app).get('/api/v1/me').set('X-App-Version', '1.2.0')).status).toBe(401);
    expect((await request(app).get('/api/v1/me')).status).toBe(401);
  });

  it('body: non-JSON → 415, JSON over 100 KB → 413', async () => {
    const app = await createTestApp();
    const text = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'text/plain')
      .send('x');
    expect(text.status).toBe(415);
    const big = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'a'.repeat(101 * 1024) });
    expect(big.status).toBe(413);
  });

  it('unknown route → 404 not-found', async () => {
    const res = await request(await createTestApp()).get('/api/v1/nope');
    expect(res.status).toBe(404);
  });
});
