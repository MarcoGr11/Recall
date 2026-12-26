// SEC-01: некоректні входи → 4xx замість 500; SEC-08: рядок запиту не потрапляє в журнал.
import { connect } from 'node:net';
import { Writable } from 'node:stream';
import express from 'express';
import nock from 'nock';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/config/logger.js';
import { errorHandler } from '../../src/inbound/http/middleware/errorHandler.js';
import { COURSE_ID, createTestApp, signToken } from '../helpers/app.js';
import { makePdf } from '../helpers/pdf.js';

const auth = () => ({ Authorization: `Bearer ${signToken()}` });
const ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a94';
const C = `/api/v1/courses/${COURSE_ID}`;
const MATERIALS = `${C}/topics/${ID}/lecture-materials`;
const EVENTS = `/api/v1/attempts/${ID}/events`;

/** Сервіси, які запам'ятовують виклики: відхилений запит до Core не доходить. */
async function app() {
  /** @type {any[][]} */
  const calls = [];
  const record = async (/** @type {any[]} */ ...args) => (calls.push(args), {});
  const service = new Proxy({}, { get: () => record });
  return {
    calls,
    app: await createTestApp({
      authService: { register: record, login: record },
      courseService: service,
      moderationService: service,
      antiCheatEventService: service,
    }),
  };
}

/** @param {import('supertest').Response} res @param {number} status @param {string} [pointer] */
const expectProblem = (res, status, pointer) => {
  expect(res.status).toBe(status);
  expect(res.type).toBe('application/problem+json');
  if (pointer !== undefined) expect(res.body.errors[0].pointer).toBe(pointer);
};

describe('invalid input → 4xx, never 500 (SEC-01)', () => {
  const NUL = 'а\u0000б';
  it.each([
    ['course title', 'post', '/api/v1/courses', { title: NUL }, '/title'],
    ['topic title', 'post', `${C}/topics`, { title: NUL }, '/title'],
    [
      'control event title',
      'post',
      `${C}/control-events`,
      { type: 'exam', title: NUL, eventDate: '2026-12-29', topicIds: [ID] },
      '/title',
    ],
    [
      'option text of a question',
      'post',
      `${C}/questions`,
      {
        topicId: ID,
        type: 'single',
        stem: 'x',
        options: [
          { text: 'a', isCorrect: true },
          { text: NUL, isCorrect: false },
        ],
      },
      '/options/1/text',
    ],
    [
      'rejection reason',
      'post',
      `${C}/questions/${ID}/rejection`,
      { version: 1, reason: NUL },
      '/reason',
    ],
    [
      'displayName',
      'post',
      '/api/v1/auth/register',
      {
        email: 'a@chnu.edu.ua',
        password: 'x'.repeat(16),
        displayName: NUL,
        termsVersion: '2026-11',
      },
      '/displayName',
    ],
  ])('U+0000 in %s → 400 with its pointer', async (_name, method, path, body, pointer) => {
    const t = await app();
    const res = await /** @type {any} */ (request(t.app))[method](path).set(auth()).send(body);
    expectProblem(res, 400, pointer);
    expect(t.calls).toEqual([]);
  });

  /** Сире multipart-тіло. @param {string} filename @param {string} [end] @param {string} [type] */
  const multipart = (filename, end = '\r\n--b--\r\n', type = 'application/pdf') =>
    Buffer.concat([
      Buffer.from(
        `--b\r\nContent-Disposition: form-data; name="file"; filename${filename.startsWith("UTF-8''") ? `*=${filename}` : `="${filename}"`}\r\nContent-Type: ${type}\r\n\r\n`,
      ),
      makePdf(['text']),
      Buffer.from(end),
    ]);
  const TYPE = 'multipart/form-data; boundary=b';

  it.each([
    ['cut off body', TYPE, 'a.pdf', ''],
    ['line break in the part header', TYPE, 'a\r\n.pdf', undefined],
    ['no boundary', 'multipart/form-data', 'a.pdf', undefined],
  ])('multipart: %s → 400', async (_name, contentType, filename, end) => {
    const t = await app();
    for (const [path, partType] of [
      [MATERIALS, 'application/pdf'],
      [`${C}/question-imports`, 'text/csv'],
    ]) {
      const res = await request(t.app)
        .post(path)
        .set(auth())
        .set('Content-Type', contentType)
        .send(multipart(filename, end, partType));
      expectProblem(res, 400, '');
    }
    expect(t.calls).toEqual([]);
  });

  it('U+0000 in the file name → 400', async () => {
    const t = await app();
    const res = await request(t.app)
      .post(MATERIALS)
      .set(auth())
      .set('Content-Type', TYPE)
      .send(multipart("UTF-8''a%00.pdf"));
    expectProblem(res, 400, '/file');
    expect(t.calls).toEqual([]);
  });

  it('valid multipart still reaches the service', async () => {
    const t = await app();
    const res = await request(t.app)
      .post(MATERIALS)
      .set(auth())
      .set('Content-Type', TYPE)
      .send(multipart('Лекція.pdf'));
    expect(res.status).toBe(201);
    expect(t.calls[0][3].originalName).toBe('Лекція.pdf');
  });

  it('eventDate and occurredAt: years outside 2000–2099 → 400', async () => {
    const t = await app();
    for (const eventDate of ['0000-01-01', '0001-01-01', '1999-12-31', '2100-01-01']) {
      const body = { type: 'exam', title: 't', eventDate, topicIds: [ID] };
      expectProblem(
        await request(t.app).post(`${C}/control-events`).set(auth()).send(body),
        400,
        '/eventDate',
      );
    }
    for (const occurredAt of ['0000-01-01T00:00:00Z', '1970-01-01T00:00:00Z'])
      expectProblem(
        await request(t.app)
          .post(EVENTS)
          .set(auth())
          .send({ events: [{ clientEventId: ID, type: 'screenshot', occurredAt }] }),
        400,
        '/events/0/occurredAt',
      );
    expect(t.calls).toEqual([]);
  });

  it('occurredAt reaches the service in UTC', async () => {
    const t = await app();
    const occurredAt = '2026-12-26T10:00:00+16:00';
    const res = await request(t.app)
      .post(EVENTS)
      .set(auth())
      .send({ events: [{ clientEventId: ID, type: 'screenshot', occurredAt }] });
    expect(res.status).toBe(200);
    expect(t.calls[0][2].events[0].occurredAt).toBe('2026-12-25T18:00:00.000Z');
  });

  it('body: unknown charset or encoding → 415', async () => {
    const t = await app();
    /** @param {Record<string, string>} headers */
    const login = (headers) =>
      request(t.app)
        .post('/api/v1/auth/login')
        .set({ 'Content-Type': 'application/json', ...headers })
        .send('{"email":"a@chnu.edu.ua","password":"x"}');
    expectProblem(await login({ 'Content-Type': 'application/json; charset=foo' }), 415);
    expectProblem(await login({ 'Content-Encoding': 'foo' }), 415);
  });

  // Через сокет і без перехоплення nock: клієнт сам відхиляє такі запити ще до надсилання.
  it.each([
    ['broken %-escape in the path', 'GET /api/v1/courses/%E0%A4%A HTTP/1.1', '', ''],
    [
      'broken gzip',
      'POST /api/v1/auth/login HTTP/1.1',
      'Content-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: 4\r\n',
      'abcd',
    ],
  ])('%s → 400', async (_name, line, headers, body) => {
    nock.restore();
    const server = (await app()).app.listen(0);
    try {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
      const answer = await new Promise((resolve, reject) => {
        let text = '';
        connect(port, '127.0.0.1')
          .on('data', (chunk) => (text += chunk))
          .on('end', () => resolve(text))
          .on('error', reject)
          .write(
            `${line}\r\nHost: x\r\nConnection: close\r\nAuthorization: Bearer ${signToken()}\r\n${headers}\r\n${body}`,
          );
      });
      expect(answer).toMatch(/^HTTP\/1\.1 400 /);
      expect(answer).toContain('/problems/validation-error');
    } finally {
      server.close();
      nock.activate();
    }
  });

  it('signed token with sub or sid that is not a UUID → 401', async () => {
    const t = await app();
    for (const claims of [{ sub: 'admin' }, { sid: 'x' }]) {
      const res = await request(t.app)
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${signToken(claims)}`);
      expectProblem(res, 401);
    }
  });

  it('PostgreSQL rejects a value → 400; disk failure during upload stays 500', async () => {
    const send = (/** @type {string} */ code) =>
      request(
        express()
          .get('/x', (_req, _res, next) => next(Object.assign(new Error('pg'), { code })))
          .use(errorHandler(createLogger({ name: 'test', level: 'silent' }))),
      ).get('/x');
    for (const code of ['22007', '22008', '22021', '22P02'])
      expectProblem(await send(code), 400, '');
    for (const code of ['22003', '23505', 'ENOSPC']) expectProblem(await send(code), 500);
  });
});

describe('access log (SEC-08)', () => {
  it('has the path but not the query string', async () => {
    let out = '';
    const sink = new Writable({ write: (chunk, _enc, cb) => ((out += chunk), cb()) });
    const app = await createTestApp({ logger: createLogger({ name: 't' }, sink) });
    await request(app).get('/api/v1/me?access_token=secret-value').set(auth());
    const line = out
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .find((l) => l.res);
    expect(line.req).toMatchObject({ method: 'GET', url: '/api/v1/me' });
    expect(line.req.headers.authorization).toBe('[Redacted]');
    expect(out).not.toContain('secret-value');
  });
});
