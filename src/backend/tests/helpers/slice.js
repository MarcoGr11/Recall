// Контрактний набір зрізу ↔ docs/api/openapi.yaml: для кожної операції — успішна відповідь і
// кожен оголошений код помилки; тіло перевіряється схемою статусу. Сервіси Core — підробки:
// перевіряється HTTP-шар (CourseRoleGuard, схеми zod, лімітери, ErrorHandler).
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../../src/core/errors/index.js';
import { createTestApp, signToken } from './app.js';
import { assertMatchesContract } from './contract.js';
import { operations } from './openapi.js';

/**
 * operationId → запит, сервіс Core і метод, успішний результат, доменні помилки сервісу.
 * guard — маршрут з courseId і x-roles: 403 і 404 дає також CourseRoleGuard. reserved — коди,
 * оголошені в контракті без умови в документації: у зрізі не виникають і не перевіряються.
 * headers — заголовки кожного запиту операції (наприклад, Idempotency-Key).
 * @typedef {Record<string, { path: string, method: 'get' | 'post' | 'put' | 'patch' | 'delete',
 *   body?: object, query?: string, headers?: Record<string, string>, service: string,
 *   fn: string, result?: unknown,
 *   guard?: boolean, errors?: Record<number, string[]>, reserved?: number[] }>} Slice
 */

/** @param {Slice} SLICE */
export function contractSlice(SLICE) {
  /** @param {import('express').Express} app @param {string} id @param {object} [o] */
  function send(app, id, { body = SLICE[id].body, token = true, path = SLICE[id].path } = {}) {
    const { method, query = '' } = SLICE[id];
    const req = request(app)[method](`/api/v1${path}${query}`);
    if (token) req.set('Authorization', `Bearer ${signToken()}`);
    if (SLICE[id].headers) req.set(SLICE[id].headers);
    return body === undefined ? req : req.send(body);
  }

  /** @param {string} id @param {() => Promise<unknown>} impl @param {object} [options] */
  const appWith = (id, impl, options = {}) =>
    createTestApp({ [SLICE[id].service]: { [SLICE[id].fn]: impl }, ...options });

  /** Набір перевірок кожної операції зрізу. */
  function describeOperations() {
    const ops = operations().filter((o) => o.operationId in SLICE);
    describe.each(ops.map((op) => [op.operationId, op]))('%s', (id, op) => {
      const spec = SLICE[id];
      const declared = Object.keys(op.op.responses).map(Number);
      /** @type {Set<number>} */
      const covered = new Set();
      const check = (
        /** @type {import('supertest').Response} */ res,
        /** @type {number} */ status,
      ) => {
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

      it.runIf(spec.guard)(
        'CourseRoleGuard: not a member → 403, deleted course → 404',
        async () => {
          const outsider = await appWith(id, async () => spec.result, {
            roleInCourse: async () => null,
          });
          const forbidden = await send(outsider, id);
          check(forbidden, 403);
          expect(forbidden.body.type).toBe('/problems/forbidden');
          const deleted = await appWith(id, async () => spec.result, {
            roleInCourse: throwing(new DomainError('not-found')),
          });
          check(await send(deleted, id), 404);
        },
      );

      it.runIf(declared.includes(400))('malformed request → 400 validation-error', async () => {
        const app = await appWith(id, async () => spec.result);
        const res = spec.body
          ? await send(app, id, { body: { ...spec.body, unexpected: true } })
          : spec.query
            ? await request(app)
                [spec.method](`/api/v1${spec.path}?page=101`)
                .set('Authorization', `Bearer ${signToken()}`)
            : await send(app, id, {
                path: spec.path.replace(/[0-9a-f-]{36}(?!.*[0-9a-f-]{36})/, 'not-a-uuid'),
              });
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
          .set(spec.headers ?? {})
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
        expect([...covered].sort()).toEqual(
          declared.filter((s) => !spec.reserved?.includes(s)).sort(),
        );
      });
    });
  }

  return { send, appWith, describeOperations };
}

export const throwing = (/** @type {Error} */ err) => async () => Promise.reject(err);
