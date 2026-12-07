// Відповіді ↔ docs/api/openapi.yaml: кожну з 69 операцій викликано без токена, зі старою
// версією застосунку і з коректним токеном; тіло кожної відповіді перевіряється схемою openapi
// для цього статусу. 501 not-implemented — стан каркаса (бізнес-логіки ще немає), у openapi не
// описується і перевіряється схемою Problem.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, signToken } from '../helpers/app.js';
import { assertMatchesContract } from '../helpers/contract.js';
import { operations } from '../helpers/openapi.js';

const UUID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a93';

/** @type {import('express').Express} */
let app;
beforeAll(async () => {
  app = await createTestApp();
});

const call = (/** @type {ReturnType<typeof operations>[number]} */ op) => {
  const url = `/api/v1${op.path.replace(/\{\w+\}/g, UUID)}`;
  const req = request(app)[/** @type {'get'} */ (op.method)](url);
  return ['post', 'put', 'patch'].includes(op.method) ? req.send({}) : req;
};

describe.each(operations().map((op) => [`${op.method.toUpperCase()} ${op.path}`, op]))(
  '%s',
  (_name, op) => {
    it.skipIf(op.public)('without token → 401 as declared', async () => {
      const res = await call(op);
      expect(res.status).toBe(401);
      assertMatchesContract(op, res);
    });

    it('outdated X-App-Version → 426 as declared', async () => {
      const res = await call(op).set('X-App-Version', '0.0.1');
      expect(res.status).toBe(426);
      assertMatchesContract(op, res);
    });

    it('authorized call → declared status or 501 Problem', async () => {
      const res = await call(op).set('Authorization', `Bearer ${signToken()}`);
      assertMatchesContract(op, res);
    });
  },
);
