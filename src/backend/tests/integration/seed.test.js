// Seed: лише поза production; повторний запуск (повторний docker compose up) не дублює дані.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seed } from '../../src/composition/seed.js';
import { DailyPlanPrioritizer } from '../../src/core/modules/scheduling/index.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { freshSchema, rowCounts, runScript, TEST_DB, truncateAll } from '../helpers/db.js';

/** @type {import('kysely').Kysely<any>} */
let db;
beforeAll(async () => {
  db = await freshSchema();
});
afterAll(() => db.destroy());

const env = (/** @type {string} */ nodeEnv) => ({
  NODE_ENV: nodeEnv,
  DATABASE_URL: TEST_DB.migrator,
  ALLOWED_EMAIL_DOMAINS: 'chnu.edu.ua',
});

describe('seed', () => {
  it('migrate + seed twice (сервіс migrate при повторному docker compose up) — без дублікатів', async () => {
    await truncateAll(db);
    for (const script of ['src/composition/migrate.js', 'src/composition/seed.js']) {
      expect(runScript(script, env('development')).status).toBe(0);
    }
    const first = await rowCounts(db);
    expect(first).toMatchObject({ users: 7, courses: 2, topics: 7, questions: 28 });

    for (const script of ['src/composition/migrate.js', 'src/composition/seed.js']) {
      expect(runScript(script, env('development')).status).toBe(0);
    }
    expect(await rowCounts(db)).toEqual(first);
    expect(await seed(db, { domain: 'chnu.edu.ua' })).toEqual({ skipped: true });
  });

  it('student1 sees a ready daily plan: overdue topics before the module, maintenance, new topics', async () => {
    const { id } = await db
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'student1@chnu.edu.ua')
      .executeTakeFirstOrThrow();
    const plan = await new DailyPlanPrioritizer(
      createRepositories(new PgTransactionManager(db)),
    ).getPlan(id);
    expect(plan.state).toBe('ready');
    expect(plan.topics.map((t) => [t.topicTitle, t.list])).toEqual([
      ['Реляційна модель', 'active'],
      ['SQL: вибірка даних', 'active'],
      ['Нормалізація', 'active'],
      ['Транзакції та ізоляція', 'active'],
      ['Графи', 'maintenance'],
      ['Сортування', 'maintenance'],
    ]);
  });

  it.each(['src/composition/seed.js', 'src/composition/reset.js'])(
    '%s refuses to run with NODE_ENV=production and leaves data intact',
    async (script) => {
      const before = await rowCounts(db);
      const r = runScript(script, env('production'));
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/development-only/);
      expect(await rowCounts(db)).toEqual(before);
    },
  );

  it('seed() itself refuses in production (second line of defence)', async () => {
    await truncateAll(db);
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(seed(db, { domain: 'chnu.edu.ua' })).rejects.toThrow(/development-only/);
    } finally {
      process.env.NODE_ENV = saved;
    }
    expect((await rowCounts(db)).users).toBe(0);
  });
});
