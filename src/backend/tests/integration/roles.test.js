// Мінімальні права ролей PostgreSQL (§2.4): перевірка під справжніми ролями recall_app і
// recall_worker (у CI — з паролями).
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, createUser, freshSchema } from '../helpers/db.js';

/** @type {Record<'migrator' | 'app' | 'worker', import('kysely').Kysely<any>>} */
const db = /** @type {any} */ ({});
beforeAll(async () => {
  db.migrator = await freshSchema();
  db.app = connect('app');
  db.worker = connect('worker');
});
afterAll(() => Promise.all(Object.values(db).map((d) => d.destroy())));

describe('recall_app', () => {
  it('reads and writes domain tables', async () => {
    const user = await createUser(db.app);
    expect(user.id).toBeTruthy();
  });

  it('audit_log: INSERT and SELECT only', async () => {
    const actor = await createUser(db.migrator);
    await db.app
      .insertInto('audit_log')
      .values({ actor_id: actor.id, action: 'create', entity: 'course', entity_id: actor.id })
      .execute();
    expect(await db.app.selectFrom('audit_log').selectAll().execute()).toHaveLength(1);
    await expect(db.app.updateTable('audit_log').set({ meta: null }).execute()).rejects.toThrow(
      /permission denied/,
    );
    await expect(db.app.deleteFrom('audit_log').execute()).rejects.toThrow(/permission denied/);
  });

  it('cannot change the schema', async () => {
    await expect(sql`CREATE TABLE x (i int)`.execute(db.app)).rejects.toThrow(/permission denied/);
  });
});

describe('recall_worker', () => {
  it('reads generation inputs but not users', async () => {
    await db.worker.selectFrom('questions').selectAll().execute();
    await expect(db.worker.selectFrom('users').selectAll().execute()).rejects.toThrow(
      /permission denied/,
    );
  });

  it('cannot delete accounts or change the audit log (BR-12)', async () => {
    for (const table of ['users', 'refresh_tokens', 'audit_log'])
      await expect(db.worker.deleteFrom(table).execute()).rejects.toThrow(/permission denied/);
  });
});
