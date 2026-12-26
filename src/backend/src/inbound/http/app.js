// Backend API: HTTP-конвеєр у порядку рис. 2.3 — RequestContext → SecurityHeaders →
// IpRateLimiter → AppVersion (426) → BodyParser → [маршрут: JwtAuth → UserRateLimiter →
// умови використання → CourseRoleGuard → Upload → Validation → контролер] → ErrorHandler.
import express from 'express';
import { pinoHttp } from 'pino-http';
import { DomainError } from '../../core/errors/index.js';
import { healthController } from './health.js';
import { appVersion } from './middleware/appVersion.js';
import { errorHandler } from './middleware/errorHandler.js';
import { requestContextMiddleware } from './middleware/requestContext.js';
import { securityHeaders } from './middleware/securityHeaders.js';
import { routes as allRoutes } from './routes/index.js';
import { createApiRouter } from './routes/registry.js';

/** BodyParser: JSON ≤ 100 КБ (413); інший Content-Type тіла, крім multipart → 415. */
const jsonBody = express.json({ limit: '100kb' });
/** @type {import('express').RequestHandler} */
function bodyParser(req, res, next) {
  const hasBody = Number(req.get('Content-Length') ?? 0) > 0 || req.get('Transfer-Encoding');
  if (hasBody && !req.is('application/json') && !req.is('multipart/form-data'))
    return next(new DomainError('unsupported-media-type'));
  jsonBody(req, res, next);
}

/**
 * @param {object} deps
 * @param {import('../../composition/createCore.js').Core} deps.core
 * @param {import('pino').Logger} deps.logger
 * @param {ReturnType<typeof import('./middleware/jwtAuth.js').createTokenVerifier>} deps.verifyToken
 * @param {import('./middleware/rateLimiters.js').RateLimiters} deps.limiters
 * @param {string} deps.minAppVersion
 * @param {string[]} [deps.trustProxy] адреси Reverse Proxy; за замовчуванням — нікому не довіряти
 * @param {object} [deps.openapi] специфікація для Swagger UI (лише NODE_ENV ≠ production)
 * @param {import('./routes/registry.js').RouteDefinition[]} [deps.routes]
 */
export async function createApp({
  core,
  logger,
  verifyToken,
  limiters,
  minAppVersion,
  trustProxy = [],
  openapi,
  routes = allRoutes,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy); // X-Forwarded-For — лише від Reverse Proxy (§2.4)

  app.use(requestContextMiddleware);
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => res.locals.requestId,
      quietReqLogger: true,
      // Без рядка запиту: у ньому може опинитися токен (SEC-08).
      serializers: {
        req: ({ id, method, url, headers, remoteAddress }) => ({
          id,
          method,
          url: url.split('?')[0],
          headers,
          remoteAddress,
        }),
      },
      autoLogging: { ignore: (req) => req.url === '/health' },
    }),
  );
  app.get('/health', healthController(core.platform.healthService));
  app.use(securityHeaders);

  if (openapi) {
    const swaggerUi = await import('swagger-ui-express');
    app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapi));
  }

  app.use(limiters.ip, appVersion(minAppVersion), bodyParser);
  app.use('/api/v1', createApiRouter(routes, { core, verifyToken, limiters }));
  app.use((_req, _res, next) => next(new DomainError('not-found')));
  app.use(errorHandler(logger));
  return app;
}
