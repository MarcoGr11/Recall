// Перевірка відповіді за docs/api/openapi.yaml: статус оголошено для операції, тіло і
// Content-Type відповідають схемі цього статусу (ajv). 501 not-implemented — стан каркаса,
// у контракті не описується і перевіряється схемою Problem.
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { expect } from 'vitest';
import { openapi } from './openapi.js';

const ajv = new Ajv.default({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addSchema({ components: openapi.components }, 'openapi.json');
const fix = (/** @type {any} */ s) =>
  JSON.parse(JSON.stringify(s).replaceAll('"#/components/', '"openapi.json#/components/'));
const PROBLEM = ajv.compile(fix({ $ref: '#/components/schemas/Problem' }));

const deref = (/** @type {any} */ r) =>
  r?.$ref ? openapi.components.responses[r.$ref.split('/').at(-1)] : r;

/**
 * @param {{ operationId: string, op: any }} op
 * @param {import('supertest').Response} res
 */
export function assertMatchesContract(op, res) {
  const where = `${op.operationId} → ${res.status}`;
  if (res.status === 501) {
    expect(res.headers['content-type'], where).toMatch(/^application\/problem\+json/);
    expect(PROBLEM(res.body), `${where}: ${ajv.errorsText(PROBLEM.errors)}`).toBe(true);
    return expect(res.body.type).toBe('/problems/not-implemented');
  }
  const declared = deref(op.op.responses[String(res.status)]);
  expect(declared, `${where}: status is not declared in openapi.yaml`).toBeDefined();
  if (declared.headers?.['Retry-After'])
    expect(Number(res.headers['retry-after']), `${where}: Retry-After`).toBeGreaterThanOrEqual(1);
  if (!declared.content) return expect(res.text, where).toBe('');
  const [type, media] = Object.entries(declared.content)[0];
  expect(res.headers['content-type'], where).toContain(type);
  const validate = ajv.compile(fix(media.schema));
  const body = type.includes('json') ? res.body : res.text; // text/csv — рядок
  expect(validate(body), `${where}: ${ajv.errorsText(validate.errors)}`).toBe(true);
}
