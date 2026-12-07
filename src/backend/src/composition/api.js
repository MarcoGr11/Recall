// Точка входу Backend API (Composition Root): адаптери → createCore → HTTP + Socket.io.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { createApp } from '../inbound/http/app.js';
import { createTokenVerifier } from '../inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../inbound/http/middleware/rateLimiters.js';
import { startJobEventsListener } from '../inbound/queue/jobEventsListener.js';
import { attachProgressGateway } from '../inbound/socket/progressGateway.js';
import { createRedis } from '../outbound/queue/bullmqJobQueue.js';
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
const core = createCore(adapters, coreConfig(env));
const verifyToken = createTokenVerifier(/** @type {any} */ (env));

const app = await createApp({
  core,
  logger,
  verifyToken,
  limiters: createRateLimiters(redis),
  minAppVersion: env.MIN_APP_VERSION,
  openapi:
    env.NODE_ENV === 'production'
      ? undefined
      : parse(readFileSync(resolve(BACKEND_ROOT, env.OPENAPI_PATH), 'utf8')),
});

const server = createServer(app);
const io = attachProgressGateway(server, { core, verifyToken, logger });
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
