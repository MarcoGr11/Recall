// Контракт docs/api/openapi.yaml для тестів: перелік операцій з x-roles і security.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export const OPENAPI_PATH = new URL('../../../../docs/api/openapi.yaml', import.meta.url);
export const openapi = parse(readFileSync(OPENAPI_PATH, 'utf8'));

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** @returns {{ method: string, path: string, operationId: string, public: boolean, roles: string[] | null, op: any }[]} */
export function operations() {
  return Object.entries(openapi.paths).flatMap(([path, item]) =>
    METHODS.filter((m) => item[m]).map((method) => {
      const op = item[method];
      return {
        method,
        path,
        operationId: op.operationId,
        public: Array.isArray(op.security) && op.security.length === 0,
        roles: op['x-roles'] ?? null,
        op,
      };
    }),
  );
}

/** '/courses/:courseId' → '/courses/{courseId}' */
export const toOpenApiPath = (/** @type {string} */ p) => p.replace(/:(\w+)/g, '{$1}');
