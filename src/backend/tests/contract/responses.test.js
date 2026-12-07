// Відповіді ↔ docs/api/openapi.yaml: кожну з 69 операцій викликано без токена, зі старою
// версією застосунку і з коректним токеном; тіло кожної відповіді перевіряється схемою openapi
// для цього статусу. 501 not-implemented — стан каркаса (бізнес-логіки ще немає), у openapi не
// описується і перевіряється схемою Problem.
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, signToken } from '../helpers/app.js';
import { openapi, operations } from '../helpers/openapi.js';

const ajv = new Ajv.default({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addSchema({ components: openapi.components }, 'openapi.json');
const fix = (/** @type {any} */ s) =>
  JSON.parse(JSON.stringify(s).replaceAll('"#/components/', '"openapi.json#/components/'));
const PROBLEM = ajv.compile(fix({ $ref: '#/components/schemas/Problem' }));

const UUID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a93';
const deref = (/** @type {any} */ r) =>
  r?.$ref ? openapi.components.responses[r.$ref.split('/').at(-1)] : r;

/**
 * @param {ReturnType<typeof operations>[number]} op
 * @param {import('supertest').Response} res
 */
function assertMatchesContract(op, res) {
  const where = `${op.operationId} → ${res.status}`;
  if (res.status === 501) {
    expect(res.headers['content-type'], where).toMatch(/^application\/problem\+json/);
    expect(PROBLEM(res.body), `${where}: ${ajv.errorsText(PROBLEM.errors)}`).toBe(true);
    return expect(res.body.type).toBe('/problems/not-implemented');
  }
  const declared = deref(op.op.responses[String(res.status)]);
  expect(declared, `${where}: status is not declared in openapi.yaml`).toBeDefined();
  if (!declared.content) return expect(res.text, where).toBe('');
  const [type, media] = Object.entries(declared.content)[0];
  expect(res.headers['content-type'], where).toContain(type);
  const validate = ajv.compile(fix(media.schema));
  expect(validate(res.body), `${where}: ${ajv.errorsText(validate.errors)}`).toBe(true);
}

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
