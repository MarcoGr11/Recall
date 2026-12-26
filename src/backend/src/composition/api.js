// Точка входу Backend API (Composition Root): адаптери → createCore → HTTP + Socket.io.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { createApp } from '../inbound/http/app.js';
import { createTokenIssuer, createTokenVerifier } from '../inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../inbound/http/middleware/rateLimiters.js';
import { startJobEventsListener } from '../inbound/queue/jobEventsListener.js';
import { attachProgressGateway } from '../inbound/socket/progressGateway.js';
import { RedisIdempotencyStore } from '../outbound/idempotency/redisIdempotencyStore.js';
import { RedisSessionRevocations } from '../outbound/session/redisSessionRevocations.js';
import { createRedis } from '../outbound/queue/bullmqJobQueue.js';
import { createCourseRooms } from '../inbound/socket/courseRooms.js';
import { buildAdapters, coreConfig, onShutdown } from './adapters.js';
import { createCore } from './createCore.js';

const BACKEND_ROOT = fileURLToPath(new URL('../..', import.meta.url));

const env = loadEnv('api');
const logger = createLogger({ level: env.LOG_LEVEL, name: 'api' });
const redisError = (/** @type {Error} */ err) => logger.warn({ err: err.message }, 'redis error');

// Швидка відмова команд за недоступності Redis: постановка в чергу → 503, ліміти → пам'ять.
const redis = createRedis(env.REDIS_URL, redisError, {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
});

const { db, adapters } = buildAdapters({ env, logger, poolMax: 10, redis });
const courseRooms = createCourseRooms();
const core = createCore(
  {
    ...adapters,
    courseRooms,
    idempotencyStore: new RedisIdempotencyStore(redis),
    sessionRevocations: new RedisSessionRevocations(redis, logger),
    accessTokenIssuer: createTokenIssuer(/** @type {any} */ (env)),
  },
  coreConfig(env),
);
const verifyToken = createTokenVerifier(/** @type {any} */ (env));

const app = await createApp({
  core,
  logger,
  verifyToken,
  limiters: createRateLimiters(redis),
  minAppVersion: env.MIN_APP_VERSION,
  trustProxy: env.TRUST_PROXY,
  openapi: env.NODE_ENV === 'production' ? undefined : swaggerSpec(),
});

/** Swagger UI (/api/docs) виконує запити до цього ж сервера; сервери контракту — далі в переліку. */
function swaggerSpec() {
  const spec = parse(readFileSync(resolve(BACKEND_ROOT, env.OPENAPI_PATH), 'utf8'));
  return { ...spec, servers: [{ url: '/api/v1', description: 'Цей сервер' }, ...spec.servers] };
}

const server = createServer(app);
const io = attachProgressGateway(server, { core, verifyToken, logger });
courseRooms.bind(io);
const jobEvents = startJobEventsListener({
  connectionFactory: () => createRedis(env.REDIS_URL, redisError),
  progressPublisher: core.monitoring.progressPublisher,
});

server.listen(env.PORT, () => logger.info({ port: env.PORT }, 'Backend API listening'));

onShutdown(logger, async () => {
  await new Promise((r) => io.close(() => r(undefined)));
  await jobEvents.close();
  await adapters.jobQueue.close();
  await db.destroy();
  redis.disconnect();
});
