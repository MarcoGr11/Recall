// Реєстр маршрутів ↔ docs/api/openapi.yaml: 1:1 за методом і шляхом, декларації доступу ↔
// security і x-roles (§2.4 «Контроль доступу»).
import { describe, expect, it } from 'vitest';
import { routes } from '../../src/inbound/http/routes/index.js';
import { operations, toOpenApiPath } from '../helpers/openapi.js';

const key = (/** @type {{ method: string, path: string }} */ r) =>
  `${r.method.toUpperCase()} ${r.path}`;
const ops = operations();
const registered = new Map(
  routes.map((r) => [key({ method: r.method, path: toOpenApiPath(r.path) }), r]),
);

describe('route registry ↔ openapi.yaml', () => {
  it('contains 69 operations', () => {
    expect(ops).toHaveLength(69);
    expect(routes).toHaveLength(69);
  });

  it('matches operations 1:1 by method, path and operationId', () => {
    expect([...registered.keys()].sort()).toEqual(ops.map(key).sort());
    for (const op of ops) expect(registered.get(key(op))?.operationId).toBe(op.operationId);
  });

  it.each(ops.map((op) => [key(op), op]))('%s: access matches security and x-roles', (_k, op) => {
    const { access } = /** @type {any} */ (registered.get(key(op)));
    if (op.public) return expect(access).toEqual({ kind: 'public' });
    if (op.roles && op.path.includes('{courseId}'))
      return expect(access).toEqual({ kind: 'course', roles: op.roles });
    expect(access).toEqual({ kind: 'authenticated', serviceRoles: op.roles ?? [] });
  });
});
