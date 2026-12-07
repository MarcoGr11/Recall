import { sql } from 'kysely';
import { NO_MIGRATIONS } from 'kysely/migration';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigrator } from '../../src/composition/migrate.js';
import {
  createCourse,
  createUser,
  freshSchema,
  runScript,
  TEST_DB,
  truncateAll,
} from '../helpers/db.js';

/** @type {import('kysely').Kysely<any>} */
let db;
beforeAll(async () => {
  db = await freshSchema();
});
afterAll(() => db.destroy());

const tableCount = async () =>
  Number(
    /** @type {any} */ (
      (
        await sql`SELECT count(*) AS n FROM pg_tables
        WHERE schemaname = 'public' AND tablename NOT LIKE 'kysely_%'`.execute(db)
      ).rows[0]
    ).n,
  );

describe('migrations (§2.7)', () => {
  it('db:verify: live schema ↔ §2.7 ↔ openapi enums — 0 discrepancies', () => {
    const r = runScript('scripts/verify-schema.js', { DATABASE_URL: TEST_DB.migrator });
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('Розбіжностей: 0');
    expect(r.status).toBe(0);
  });

  it('roll back to nothing and forward again', async () => {
    const migrator = createMigrator(db);
    expect((await migrator.migrateTo(NO_MIGRATIONS)).error).toBeUndefined();
    expect(await tableCount()).toBe(0);
    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    expect(await tableCount()).toBe(26);
  });

  it('enforces the one-owner invariant and CASCADE on token tables', async () => {
    await truncateAll(db);
    const a = await createUser(db);
    const b = await createUser(db);
    const course = await createCourse(db, a.id);
    await expect(
      db
        .insertInto('course_members')
        .values({ course_id: course.id, user_id: b.id, role: 'owner' })
        .execute(),
    ).rejects.toMatchObject({ constraint: 'course_members_owner_key' });

    await db
      .insertInto('refresh_tokens')
      .values({
        user_id: b.id,
        family_id: b.id,
        token_hash: Buffer.alloc(32, 1),
        expires_at: new Date(),
      })
      .execute();
    await db.deleteFrom('users').where('id', '=', b.id).execute();
    expect(await db.selectFrom('refresh_tokens').selectAll().execute()).toEqual([]);
  });
});
