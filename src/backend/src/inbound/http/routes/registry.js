// Реєстр маршрутів: складає ланцюжок middleware кожного маршруту в порядку рис. 2.3 і
// відхиляє маршрут без коректної декларації доступу (помилка старту).
import { Router } from 'express';
import { NotImplementedError } from '../../../core/errors/index.js';
import { courseRoleGuard } from '../middleware/courseRoleGuard.js';
import { jwtAuth } from '../middleware/jwtAuth.js';
import { accountEmail } from '../middleware/rateLimiters.js';
import { termsAccepted } from '../middleware/appVersion.js';
import { upload } from '../middleware/upload.js';
import { uuidParams, validate } from '../middleware/validation.js';

/**
 * @typedef {object} RouteDefinition
 * @property {'get' | 'post' | 'put' | 'patch' | 'delete'} method
 * @property {string} path шлях Express відносно /api/v1, параметри — `:name`
 * @property {string} operationId operationId з docs/api/openapi.yaml
 * @property {import('./access.js').Access} access
 * @property {import('../middleware/rateLimiters.js').PublicLimit} [publicLimit]
 * @property {import('../middleware/rateLimiters.js').UserLimit} [limit] ліміт після UserRateLimiter
 * @property {boolean} [reauthenticates] тіло містить поточний пароль: невірний пароль рахується
 *   тими самими лічильниками, що й невдалий вхід (SRS-NFR-SEC-08)
 * @property {'pdf' | 'import'} [upload]
 * @property {boolean} [skipTerms] GET /me, PUT /me/terms-acceptance, POST /auth/logout (SRS-FUN-82)
 * @property {import('../middleware/validation.js').RequestSchema} [schema]
 * @property {(core: import('../../../composition/createCore.js').Core) => import('express').RequestHandler} [handler]
 *   контролер; за замовчуванням — 501
 */

const KINDS = ['public', 'authenticated', 'course'];

/** @param {RouteDefinition} r */
function assertDeclared(r) {
  const id = `${r.method.toUpperCase()} ${r.path} (${r.operationId})`;
  if (!r.access || !KINDS.includes(r.access.kind))
    throw new Error(`Route ${id}: missing access declaration`);
  if (r.access.kind === 'course' && (!r.path.includes(':courseId') || r.access.roles.length === 0))
    throw new Error(`Route ${id}: requireCourseRole needs :courseId and at least one role`);
}

/**
 * @param {RouteDefinition[]} routes
 * @param {{ core: import('../../../composition/createCore.js').Core,
 *   verifyToken: ReturnType<typeof import('../middleware/jwtAuth.js').createTokenVerifier>,
 *   limiters: import('../middleware/rateLimiters.js').RateLimiters }} deps
 */
export function createApiRouter(routes, { core, verifyToken, limiters }) {
  const router = Router();
  const seen = new Set();
  for (const r of routes) {
    assertDeclared(r);
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) throw new Error(`Route ${key}: duplicate`);
    seen.add(key);

    /** @type {import('express').RequestHandler[]} */
    const chain = [];
    if (r.publicLimit) chain.push(...limiters.public[r.publicLimit]);
    if (r.access.kind !== 'public') {
      chain.push(jwtAuth(verifyToken, core.identity.authService), limiters.user);
      if (r.limit) chain.push(...limiters.authenticated[r.limit]);
      if (!r.skipTerms) chain.push(termsAccepted(core.identity.authService));
      if (r.reauthenticates)
        chain.push(accountEmail(core.identity.authService), ...limiters.failedPassword);
    }
    if (r.access.kind === 'course')
      chain.push(courseRoleGuard(core.courses.accessPolicyService, r.access.roles));
    if (r.upload) chain.push(...(r.upload === 'pdf' ? [limiters.upload] : []), upload(r.upload));
    const params = [...r.path.matchAll(/:(\w+)/g)].map((m) => m[1]);
    chain.push(validate({ ...(params.length && { params: uuidParams(params) }), ...r.schema }));
    chain.push(
      r.handler?.(core) ?? ((_req, _res, next) => next(new NotImplementedError(r.operationId))),
    );
    router[r.method](r.path, ...chain);
  }
  return router;
}
