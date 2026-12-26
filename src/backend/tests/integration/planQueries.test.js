// Запити плану на день і прогресу (BR-24, BR-01), зайвий запит перевірки умов (BR-25): справжній
// PostgreSQL, роль recall_app. Плани виконання — EXPLAIN ANALYZE тих самих запитів репозиторіїв.
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { TERMS_VERSION } from '../../src/core/modules/identity/index.js';
import { createApp } from '../../src/inbound/http/app.js';
import { createTokenVerifier } from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { signToken, TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_DB, TEST_REDIS_URL } from '../helpers/db.js';
import { createAnswer, createAttempt } from '../helpers/factory.js';
import { seedHeatmapCourse } from '../helpers/heatmap.js';

const TODAY = '2026-12-26';
/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {ReturnType<typeof createRepositories>} */ let repos;
/** @type {{ sql: string, parameters: readonly unknown[] }[]} Запити застосунку (журнал Kysely). */
let log = [];
let student = '';

beforeAll(async () => {
  db = await freshSchema();
  appDb = new Kysely({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: TEST_DB.app, max: 2 }),
    }),
    log: (e) => {
      if (e.level === 'query') log.push(e.query);
    },
  });
  repos = createRepositories(new PgTransactionManager(appDb));
  // 30 000 відповідей; один студент має ще 30 спроб — як після місяця щоденних планів.
  const { courseId } = await seedHeatmapCourse(db, { students: 300, topics: 10, answers: 10 });
  const ids = async (/** @type {string} */ table, /** @type {string} */ column) =>
    (
      await db
        .selectFrom(table)
        .select(`${column} as id`)
        .where('course_id', '=', courseId)
        .orderBy('id')
        .execute()
    ).map((r) => /** @type {string} */ (r.id));
  const questionIds = (await ids('questions', 'id')).slice(0, 10);
  student = /** @type {string} */ (
    (
      await db
        .selectFrom('course_members')
        .select('user_id')
        .where('role', '=', 'student')
        .limit(1)
        .executeTakeFirstOrThrow()
    ).user_id
  );
  for (let i = 0; i < 30; i += 1) {
    const attemptId = await createAttempt(db, {
      userId: student,
      mode: 'practice',
      courseId,
      questionIds,
      status: 'finished',
    });
    for (const questionId of questionIds) await createAnswer(db, { attemptId, questionId });
  }
  await sql`ANALYZE`.execute(db);
});
afterAll(async () => {
  await Promise.all([appDb.destroy(), db.destroy()]);
});

/** Вузли плану виконання запиту, що читає спроби. @param {() => Promise<unknown>} run */
async function planOf(run) {
  log = [];
  await run();
  const query = log.find((q) => q.sql.includes('attempts'));
  const client = new pg.Client({ connectionString: TEST_DB.app });
  await client.connect();
  const { rows } = await client.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${query?.sql}`, [
    ...(query?.parameters ?? []),
  ]);
  await client.end();
  /** @type {{ relation: string, type: string, loops: number }[]} */
  const nodes = [];
  const walk = (/** @type {any} */ p) => {
    nodes.push({ relation: p['Relation Name'], type: p['Node Type'], loops: p['Actual Loops'] });
    (p.Plans ?? []).forEach(walk);
  };
  walk(rows[0]['QUERY PLAN'][0].Plan);
  return nodes;
}

describe('plan and progress queries', () => {
  it('no deprecated Kysely calls (BR-01)', async () => {
    const spies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
    ];
    await repos.questionReadRepository.listForPlan({
      userId: student,
      today: TODAY,
      excludeAttemptId: null,
    });
    const printed = spies.flatMap((s) => s.mock.calls).join();
    spies.forEach((s) => s.mockRestore());
    expect(printed).not.toContain('deprecated');
  });

  it.each([
    [
      'listForPlan',
      () =>
        repos.questionReadRepository.listForPlan({
          userId: student,
          today: TODAY,
          excludeAttemptId: null,
        }),
    ],
    ['listStudentTopics', () => repos.attemptRepository.listStudentTopics(student)],
  ])(
    '%s reads the history of the student once, not the whole answers table (BR-24)',
    async (_n, run) => {
      const nodes = await planOf(run);
      expect(nodes.filter((n) => n.relation === 'answers').map((n) => n.type)).toEqual([
        'Index Scan',
      ]);
      expect(nodes.filter((n) => n.relation === 'attempts').map((n) => n.loops)).toEqual([1]);
    },
  );

  it('application connections run without JIT', async () => {
    const pool = connect('app');
    const { rows } = await sql`SHOW jit`.execute(pool);
    await pool.destroy();
    expect(rows).toEqual([{ jit: 'off' }]);
  });
});

describe('terms check (BR-25)', () => {
  it('a token with the current version saves one query per request', async () => {
    const redis = createRedis(TEST_REDIS_URL, () => {});
    await redis.flushdb();
    const logger = createLogger({ name: 'test', level: 'silent' });
    const app = await createApp({
      core: createCore(
        {
          ...fakeAdapters(),
          transactionManager: new PgTransactionManager(appDb),
          ...repos,
          logger,
        },
        TEST_CORE_CONFIG,
      ),
      logger,
      verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
      limiters: createRateLimiters(redis),
      minAppVersion: '1.0.0',
    });
    const queries = async (/** @type {object} */ claims) => {
      log = [];
      const res = await request(app)
        .get('/api/v1/courses')
        .set('Authorization', `Bearer ${signToken({ sub: student, ...claims })}`);
      expect(res.status).toBe(200);
      return log.length;
    };
    const without = await queries({});
    expect(await queries({ tv: TERMS_VERSION })).toBe(without - 1);
    await redis.quit();
  });
});
