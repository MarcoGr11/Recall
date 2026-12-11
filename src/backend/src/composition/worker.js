// Точка входу Generation Worker (Composition Root, ADR-001): черги generation і maintenance,
// глобальний ліміт паралелізму 2, GET /health (PostgreSQL і Redis, SRS-NFR-OBS-02).
import { createServer } from 'node:http';
import { Queue, Worker } from 'bullmq';
import { loadEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { createGenerationJobHandler } from '../inbound/queue/generationJobHandler.js';
import { createMaintenanceJobHandler, SCHEDULES } from '../inbound/queue/maintenanceJobHandler.js';
import { AnthropicLlmClient } from '../outbound/llm/anthropicLlmClient.js';
import { StubLlmClient } from '../outbound/llm/stubLlmClient.js';
import { createRedis, generationBackoff, QUEUES } from '../outbound/queue/bullmqJobQueue.js';
import { buildAdapters, coreConfig, onShutdown } from './adapters.js';
import { createCore } from './createCore.js';

const env = loadEnv('worker');
const logger = createLogger({ level: env.LOG_LEVEL, name: 'worker' });
const redisError = (/** @type {Error} */ err) => logger.warn({ err: err.message }, 'redis error');

const redis = createRedis(env.REDIS_URL, redisError);

const { db, adapters } = buildAdapters({ env, logger, poolMax: 5, redis });
const llmClient =
  env.LLM_PROVIDER === 'anthropic'
    ? new AnthropicLlmClient({ apiKey: env.ANTHROPIC_API_KEY, model: env.LLM_MODEL })
    : new StubLlmClient();
const core = createCore({ ...adapters, llmClient }, coreConfig(env));

// Не більше 2 активних задач генерації в системі незалежно від кількості процесів.
await adapters.jobQueue.generation.setGlobalConcurrency(2);

const maintenanceQueue = new Queue(QUEUES.maintenance, { connection: redis });
maintenanceQueue.on('error', () => {});
for (const { id, repeat } of Object.values(SCHEDULES))
  await maintenanceQueue.upsertJobScheduler(id, repeat, { name: id });

const workers = [
  new Worker(QUEUES.generation, createGenerationJobHandler({ core, logger }), {
    connection: createRedis(env.REDIS_URL, redisError),
    concurrency: 2,
    settings: { backoffStrategy: generationBackoff },
  }),
  new Worker(QUEUES.maintenance, createMaintenanceJobHandler({ core, logger }), {
    connection: createRedis(env.REDIS_URL, redisError),
    concurrency: 1,
  }),
];
for (const w of workers)
  w.on('failed', (job, err) => logger.warn({ jobId: job?.id, err: err.message }, 'job failed'));

const health = createServer(async (req, res) => {
  if (req.url !== '/health') return res.writeHead(404).end();
  const { db: dbStatus, queue } = await core.platform.healthService.check();
  const ok = dbStatus === 'up' && queue === 'up';
  res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: ok ? 'ok' : 'unavailable', db: dbStatus, queue }));
});
health.listen(env.WORKER_HEALTH_PORT, () => logger.info('Generation Worker started'));

onShutdown(logger, async () => {
  health.close();
  await Promise.all(workers.map((w) => w.close()));
  await maintenanceQueue.close();
  await adapters.jobQueue.close();
  await db.destroy();
  redis.disconnect();
});
