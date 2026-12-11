// Замір p95 теплової карти (SRS-NFR-PERF-01: p95 ≤ 300 мс) на 30 студентах × 10 темах ×
// 10 відповідях і на демонстраційному seed через повний HTTP-стек (JWT, CourseRoleGuard, zod, лімітери) і справжні
// PostgreSQL і Redis: 50 запитів прогріву, далі 200 вимірюваних. Запуск вручну: npm run perf
// (час на спільних раннерах CI нестабільний; у CI — перевірка кількості SQL-запитів).
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { createApp } from '../../src/inbound/http/app.js';
import { createTokenVerifier } from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { signToken, TEST_ENV } from '../helpers/app.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_REDIS_URL } from '../helpers/db.js';
import { seed } from '../../src/composition/seed.js';
import { seedHeatmapCourse } from '../helpers/heatmap.js';

const WARMUP = 50;
const MEASURED = 200;
/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {import('ioredis').Redis} */ let redis;

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  redis = createRedis(TEST_REDIS_URL, () => {});
});
afterAll(async () => {
  await redis.quit();
  await Promise.all([appDb.destroy(), db.destroy()]);
});

/** @type {import('express').Express} */ let app;

/** p50, p95, max після прогріву. @param {string} courseId @param {string} ownerId */
async function measure(courseId, ownerId) {
  const auth = `Bearer ${signToken({ sub: ownerId })}`;
  /** @type {number[]} */
  const times = [];
  for (let i = 0; i < WARMUP + MEASURED; i++) {
    if (i % 50 === 0) await redis.flushdb(); // ліміт 100 запитів/хв на користувача
    const t0 = performance.now();
    const res = await request(app)
      .get(`/api/v1/courses/${courseId}/heatmap?limit=30`)
      .set('Authorization', auth);
    const ms = performance.now() - t0;
    expect(res.status).toBe(200);
    if (i >= WARMUP) times.push(ms);
  }
  times.sort((a, b) => a - b);
  const p = (/** @type {number} */ q) => Number(times[Math.ceil(q * times.length) - 1].toFixed(1));
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
}

it('getHeatmap p95 ≤ 300 ms: 30 students × 10 topics × 10 answers and the demo seed', async () => {
  const logger = createLogger({ name: 'perf', level: 'silent' });
  const tm = new PgTransactionManager(appDb);
  app = await createApp({
    core: createCore(
      { ...fakeAdapters(), transactionManager: tm, ...createRepositories(tm), logger },
      TEST_CORE_CONFIG,
    ),
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });
  expect(await seed(db, { domain: 'chnu.edu.ua' })).not.toEqual({ skipped: true }); // порожня БД
  const big = await seedHeatmapCourse(db, { students: 30, topics: 10, answers: 10 });
  // Статистика планувальника, як після autovacuum у робочій БД: без неї щойно вставлені
  // рядки оцінюються як 1 і план з вкладеними циклами повільніший у ~10 разів.
  await sql`ANALYZE`.execute(db);
  const demo = await db
    .selectFrom('course_members as m')
    .innerJoin('courses as c', 'c.id', 'm.course_id')
    .select(['m.course_id as courseId', 'm.user_id as ownerId'])
    .where('m.role', '=', 'owner')
    .where('c.title', '=', 'Бази даних (демо)')
    .executeTakeFirstOrThrow();
  for (const { name, courseId, ownerId } of [
    { name: '30×10×10', ...big },
    { name: 'demo seed', ...demo },
  ]) {
    const r = await measure(courseId, ownerId);
    console.log(`heatmap ${name}: n=${MEASURED} p50=${r.p50} ms p95=${r.p95} ms max=${r.max} ms`);
    expect(r.p95).toBeLessThanOrEqual(300);
  }
}, 180_000);
