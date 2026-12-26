// Перевірка відповіді за docs/api/openapi.yaml: статус оголошено для операції, тіло і
// Content-Type відповідають схемі цього статусу (ajv). 501 not-implemented — стан каркаса,
// у контракті не описується і перевіряється схемою Problem.
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import supertest from 'supertest';
import { expect } from 'vitest';
import { openapi, operations } from './openapi.js';

const ajv = new Ajv.default({
  strict: false,
  allErrors: true,
  multipleOfPrecision: 6, // 2,36 / 0,01 у двійковій арифметиці — не ціле
});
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
  // terms-not-accepted описано один раз для всіх операцій (info.description, SRS-FUN-82).
  const terms = res.status === 403 && res.body.type === '/problems/terms-not-accepted';
  const declared = deref(
    op.op.responses[String(res.status)] ?? (terms && openapi.components.responses.Forbidden),
  );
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

/** Операції з шаблоном шляху; точні шляхи — перед шляхами з параметрами. */
const OPERATIONS = operations()
  .map((o) => ({ ...o, pattern: new RegExp(`^/api/v1${o.path.replace(/{\w+}/g, '[^/]+')}$`) }))
  .sort((a, b) => a.path.split('{').length - b.path.split('{').length);

/**
 * supertest, що звіряє кожну відповідь /api/v1 з контрактом (BR-26; /health — поза ним): інтеграційні тести
 * перевіряють форму відповідей справжніх сервісів і маперів, а не фікстур.
 * @param {any} app @returns {ReturnType<typeof supertest>}
 */
export const request = (app) =>
  new Proxy(supertest(app), {
    get: (/** @type {any} */ agent, method) => (/** @type {string} */ url) => {
      const path = url.split('?')[0];
      if (!path.startsWith('/api/v1/')) return agent[method](url);
      const op = OPERATIONS.find((o) => o.method === method && o.pattern.test(path));
      if (!op) throw new Error(`${String(method)} ${path}: not in openapi.yaml`);
      return agent[method](url).expect((/** @type {import('supertest').Response} */ res) =>
        assertMatchesContract(op, res),
      );
    },
  });
