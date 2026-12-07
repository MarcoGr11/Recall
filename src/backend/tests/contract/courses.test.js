// Зріз 2 «Курси, коди запрошення і учасники» ↔ docs/api/openapi.yaml: для кожної операції —
// успішна відповідь і кожен оголошений код помилки; тіло перевіряється схемою статусу. Сервіси
// Core — підробки: перевіряється HTTP-шар (CourseRoleGuard, схеми zod, лімітери, ErrorHandler).
// Бізнес-логіку на реальній БД перевіряє tests/integration/courses.test.js. copyCourse (SRS-FUN-80)
// реалізується разом із питаннями і поки повертає 501.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../../src/core/errors/index.js';
import { COURSE_ID, createTestApp, signToken, USER_ID } from '../helpers/app.js';
import { assertMatchesContract } from '../helpers/contract.js';
import { operations } from '../helpers/openapi.js';

const OTHER_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a93';
const AT = '2026-12-07T09:15:00.000Z';
const COURSE = {
  id: COURSE_ID,
  title: 'Бази даних',
  myRole: 'owner',
  completed: false,
  createdAt: AT,
};
const MEMBER = {
  userId: OTHER_ID,
  displayName: 'Олена Коваль',
  email: 'o.koval@chnu.edu.ua',
  role: 'student',
  joinedAt: AT,
};
const INVITE = {
  id: OTHER_ID,
  code: 'ABCD2345',
  role: 'student',
  expiresAt: AT,
  revokedAt: null,
  usedAt: null,
  createdAt: AT,
};
const page = (/** @type {unknown[]} */ items) => ({
  items,
  page: 1,
  limit: 20,
  total: items.length,
});

/**
 * operationId → запит, сервіс Core і метод, успішний результат, доменні помилки сервісу.
 * guard — маршрут з courseId і x-roles: 403 і 404 дає також CourseRoleGuard.
 * @type {Record<string, { path: string, method: 'get' | 'post' | 'patch' | 'delete',
 *   body?: object, query?: string, service: 'courseService' | 'invitationService', fn: string,
 *   result?: unknown, guard?: boolean, errors?: Record<number, string[]> }>}
 */
const SLICE = {
  joinCourse: {
    method: 'post',
    path: '/me/memberships',
    body: { code: 'ABCD2345' },
    service: 'invitationService',
    fn: 'joinCourse',
    result: { courseId: COURSE_ID, courseTitle: 'Бази даних', role: 'student', joinedAt: AT },
    errors: { 409: ['already-member'], 422: ['invite-code-invalid'] },
  },
  leaveCourse: {
    method: 'delete',
    path: `/me/memberships/${COURSE_ID}`,
    service: 'courseService',
    fn: 'leaveCourse',
    errors: { 404: ['not-found'], 409: ['owner-cannot-leave'] },
  },
  listMyCourses: {
    method: 'get',
    path: '/courses',
    query: '?page=1&limit=20',
    service: 'courseService',
    fn: 'listMyCourses',
    result: page([COURSE]),
  },
  createCourse: {
    method: 'post',
    path: '/courses',
    body: { title: 'Бази даних', topics: [{ title: 'Нормалізація' }, { title: 'Індекси' }] },
    service: 'courseService',
    fn: 'createCourse',
    result: COURSE,
  },
  getCourse: {
    method: 'get',
    path: `/courses/${COURSE_ID}`,
    service: 'courseService',
    fn: 'getCourse',
    result: COURSE,
    guard: true,
    errors: { 404: ['not-found'] },
  },
  updateCourse: {
    method: 'patch',
    path: `/courses/${COURSE_ID}`,
    body: { title: 'Бази даних 2027' },
    service: 'courseService',
    fn: 'updateCourse',
    result: COURSE,
    guard: true,
    errors: { 404: ['not-found'] },
  },
  deleteCourse: {
    method: 'delete',
    path: `/courses/${COURSE_ID}`,
    service: 'courseService',
    fn: 'deleteCourse',
    guard: true,
    errors: { 404: ['not-found'] },
  },
  transferOwnership: {
    method: 'post',
    path: `/courses/${COURSE_ID}/ownership-transfer`,
    body: { newOwnerId: OTHER_ID, password: 'Kv9#plume-river' },
    service: 'courseService',
    fn: 'transferOwnership',
    guard: true,
    errors: {
      403: ['reauthentication-failed', 'forbidden'],
      404: ['not-found'],
      422: ['transfer-target-invalid'],
    },
  },
  listMembers: {
    method: 'get',
    path: `/courses/${COURSE_ID}/members`,
    query: '?page=1',
    service: 'courseService',
    fn: 'listMembers',
    result: page([MEMBER]),
    guard: true,
  },
  removeMember: {
    method: 'delete',
    path: `/courses/${COURSE_ID}/members/${OTHER_ID}`,
    service: 'courseService',
    fn: 'removeMember',
    guard: true,
    errors: { 404: ['not-found'], 409: ['owner-cannot-be-removed'] },
  },
  listInviteCodes: {
    method: 'get',
    path: `/courses/${COURSE_ID}/invite-codes`,
    query: '?limit=100',
    service: 'invitationService',
    fn: 'listInviteCodes',
    result: page([INVITE, { ...INVITE, role: 'co_instructor', usedAt: AT, revokedAt: AT }]),
    guard: true,
  },
  createInviteCode: {
    method: 'post',
    path: `/courses/${COURSE_ID}/invite-codes`,
    body: { role: 'student', expiresInDays: 7 },
    service: 'invitationService',
    fn: 'createInviteCode',
    result: INVITE,
    guard: true,
    // Строк коду co_instructor понад 2 дні перевіряє сервіс (контракт: 400).
    errors: { 400: ['validation-error'] },
  },
  revokeInviteCode: {
    method: 'delete',
    path: `/courses/${COURSE_ID}/invite-codes/${OTHER_ID}`,
    service: 'invitationService',
    fn: 'revokeInviteCode',
    guard: true,
    errors: { 404: ['not-found'] },
  },
};

const ops = operations().filter((o) => o.operationId in SLICE);

/** @param {import('express').Express} app @param {string} id @param {object} [o] */
function send(app, id, { body = SLICE[id].body, token = true, path = SLICE[id].path } = {}) {
  const { method, query = '' } = SLICE[id];
  const req = request(app)[method](`/api/v1${path}${query}`);
  if (token) req.set('Authorization', `Bearer ${signToken()}`);
  return body === undefined ? req : req.send(body);
}

/** @param {string} id @param {() => Promise<unknown>} impl @param {object} [options] */
const appWith = (id, impl, options = {}) =>
  createTestApp({ [SLICE[id].service]: { [SLICE[id].fn]: impl }, ...options });
const throwing = (/** @type {Error} */ err) => async () => Promise.reject(err);

it('slice covers every Courses operation except copyCourse (SRS-FUN-80, next slices)', () => {
  const courses = operations()
    .filter((o) => o.op.tags?.includes('Courses'))
    .map((o) => o.operationId);
  expect(courses.filter((id) => !(id in SLICE))).toEqual(['copyCourse']);
});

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

  it.runIf(spec.guard)('CourseRoleGuard: not a member → 403, deleted course → 404', async () => {
    const outsider = await appWith(id, async () => spec.result, { roleInCourse: async () => null });
    const forbidden = await send(outsider, id);
    check(forbidden, 403);
    expect(forbidden.body.type).toBe('/problems/forbidden');
    const deleted = await appWith(id, async () => spec.result, {
      roleInCourse: throwing(new DomainError('not-found')),
    });
    check(await send(deleted, id), 404);
  });

  it('malformed request → 400 validation-error', async () => {
    const app = await appWith(id, async () => spec.result);
    const res = spec.body
      ? await send(app, id, { body: { ...spec.body, unexpected: true } })
      : spec.query
        ? await request(app)
            [spec.method](`/api/v1${spec.path}?page=101`)
            .set('Authorization', `Bearer ${signToken()}`)
        : await send(app, id, { path: spec.path.replace(/[0-9a-f-]{36}$/, 'not-a-uuid') });
    check(res, 400);
    expect(res.body.type).toBe('/problems/validation-error');
  });

  it('without access token → 401', async () => {
    check(await send(await appWith(id, async () => spec.result), id, { token: false }), 401);
  });

  it.runIf(spec.body)('JSON over 100 KB → 413, text/plain → 415', async () => {
    const app = await appWith(id, async () => spec.result);
    check(await send(app, id, { body: { pad: 'x'.repeat(101 * 1024) } }), 413);
    const text = request(app)
      [spec.method](`/api/v1${spec.path}`)
      .set('Authorization', `Bearer ${signToken()}`)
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

  it('PostgreSQL or Redis unavailable → 503', async () => {
    const res = await send(
      await appWith(id, throwing(new DomainError('service-unavailable', { retryAfter: 1 }))),
      id,
    );
    check(res, 503);
  });

  it('covers every status declared in openapi.yaml', () => {
    expect([...covered].sort()).toEqual(declared.sort());
  });
});

describe('HTTP layer of the slice', () => {
  it('createCourse: Location of the new course; author passed to the service', async () => {
    /** @type {any[]} */ const args = [];
    const app = await createTestApp({
      courseService: { createCourse: async (/** @type {any[]} */ ...a) => (args.push(a), COURSE) },
    });
    const res = await send(app, 'createCourse');
    expect(res.headers.location).toBe(`/api/v1/courses/${COURSE_ID}`);
    expect(args).toEqual([[USER_ID, SLICE.createCourse.body]]);
  });

  it('pagination: defaults page 1 and limit 20; limit 101 → 400', async () => {
    /** @type {any[]} */ const pages = [];
    const app = await createTestApp({
      courseService: {
        listMyCourses: async (/** @type {string} */ _u, /** @type {any} */ p) => {
          pages.push(p);
          return page([]);
        },
      },
    });
    const auth = { Authorization: `Bearer ${signToken()}` };
    expect((await request(app).get('/api/v1/courses').set(auth)).status).toBe(200);
    expect(pages).toEqual([{ page: 1, limit: 20 }]);
    expect((await request(app).get('/api/v1/courses?limit=101').set(auth)).status).toBe(400);
  });

  it('owner-only operations: co_instructor → 403 (SRS-FUN-06)', async () => {
    const app = await createTestApp({ role: 'co_instructor' });
    const auth = { Authorization: `Bearer ${signToken()}` };
    for (const id of [
      'deleteCourse',
      'removeMember',
      'createInviteCode',
      'revokeInviteCode',
      'transferOwnership',
      'updateCourse',
      'listInviteCodes',
    ]) {
      const { method, path, body } = SLICE[id];
      const req = request(app)[method](`/api/v1${path}`).set(auth);
      expect((await (body ? req.send(body) : req)).status, id).toBe(403);
    }
  });

  it('members with emails: student → 403 (SRS-FUN-76)', async () => {
    const app = await createTestApp({ role: 'student' });
    const res = await send(app, 'listMembers');
    expect(res.status).toBe(403);
  });

  it('invite code: lowercase or ambiguous characters → 400', async () => {
    const app = await createTestApp({ invitationService: { joinCourse: async () => ({}) } });
    for (const code of ['abcd2345', 'ABCD0145', 'ABCDI234', 'ABC2345'])
      expect((await send(app, 'joinCourse', { body: { code } })).status, code).toBe(400);
  });
});

describe('failed joins by invite code (SRS-NFR-SEC-08)', () => {
  const invalid = throwing(new DomainError('invite-code-invalid'));
  const join = (/** @type {import('express').Express} */ app, sub = USER_ID, ip = '10.0.0.1') =>
    request(app)
      .post('/api/v1/me/memberships')
      .set('Authorization', `Bearer ${signToken({ sub })}`)
      .set('X-Forwarded-For', ip)
      .send({ code: 'ABCD2345' });

  it('11th failed join of a user per hour → 429; another user is not blocked', async () => {
    const app = await createTestApp({ invitationService: { joinCourse: invalid } });
    for (let i = 0; i < 10; i++) expect((await join(app)).status).toBe(422);
    const eleventh = await join(app);
    expect(eleventh.status).toBe(429);
    expect(Number(eleventh.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect((await join(app, OTHER_ID)).status).toBe(422);
  });

  it('51st failed join from one IP per hour → 429 for any user', async () => {
    const app = await createTestApp({ invitationService: { joinCourse: invalid } });
    const users = Array.from({ length: 6 }, (_, i) => `0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8b0${i}`);
    for (let i = 0; i < 50; i++) expect((await join(app, users[i % 6])).status).toBe(422);
    expect((await join(app, '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8b99')).status).toBe(429);
    expect((await join(app, users[0], '10.0.0.2')).status).toBe(422);
  });

  it('successful joins and 409 already-member do not count', async () => {
    let n = 0;
    const app = await createTestApp({
      invitationService: {
        joinCourse: async () => {
          if (n++ % 2) throw new DomainError('already-member');
          return SLICE.joinCourse.result;
        },
      },
    });
    for (let i = 0; i < 20; i++) expect([201, 409]).toContain((await join(app)).status);
  });
});
