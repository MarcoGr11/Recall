// Backup Job (BR-31, SRS-NFR-REL-03): healthcheck.sh за віком останніх архівів і backup.sh —
// збій pg_dump не створює архіву. Утиліти pg_dump, age і sleep — підробки у PATH.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = (/** @type {string} */ name) =>
  new URL(`../../../../docker/backup/${name}`, import.meta.url).pathname;
/** @type {string} */ let root;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'backup-'));
  for (const d of ['backup', 'data/files', 'run/secrets', 'bin'])
    mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'run/secrets/migrator_database_url'), 'postgres://test');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const archive = (/** @type {string} */ name, /** @type {number} */ hours) => {
  const at = new Date(Date.now() - hours * 3_600_000);
  writeFileSync(join(root, 'backup', name), 'x');
  utimesSync(join(root, 'backup', name), at, at);
};
const health = () =>
  spawnSync('sh', [script('healthcheck.sh')], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, BACKUP_ROOT: root },
  });

describe('healthcheck.sh', () => {
  it('no archives or an unfinished one → unhealthy', () => {
    archive('db-1.dump.age.part', 0);
    archive('files-1.tar.age.part', 0);
    expect(health().status).toBe(1);
  });

  it('both archives within 26 h → healthy, older or only one kind → unhealthy', () => {
    archive('db-1.dump.age', 25);
    archive('files-1.tar.age', 25);
    expect(health().status).toBe(0);
    archive('db-1.dump.age', 27);
    const stale = health();
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain('no db archive newer than 26 h');
  });
});

describe('backup.sh', () => {
  /** Один прохід циклу: підробка sleep завершує скрипт. @param {number} dumpExit */
  function run(dumpExit) {
    const bin = {
      pg_dump: `echo dump; exit ${dumpExit}`,
      age: 'cat',
      sleep: 'echo "sleep $1"; exit 9',
    };
    for (const [name, body] of Object.entries(bin)) {
      writeFileSync(join(root, 'bin', name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(root, 'bin', name), 0o755);
    }
    // bash: у dash (sh Ubuntu) опція pipefail є не в усіх версіях; у контейнері — busybox ash.
    return spawnSync('bash', [script('backup.sh')], {
      encoding: 'utf8',
      env: {
        PATH: `${join(root, 'bin')}:${process.env.PATH}`,
        BACKUP_ROOT: root,
        AGE_RECIPIENT: 'age1test',
      },
    });
  }

  it('success → two archives and the next run in a day', () => {
    const r = run(0);
    expect(r.stdout).toContain('sleep 86400');
    expect(readdirSync(join(root, 'backup')).map((f) => f.replace(/-.*Z/, ''))).toEqual([
      'db.dump.age',
      'files.tar.age',
    ]);
    expect(health().status).toBe(0);
  });

  it('pg_dump failure → no archive, retry in an hour, healthcheck fails', () => {
    const r = run(1);
    expect(r.stderr).toContain('failed, retry in 1 h');
    expect(r.stdout).toContain('sleep 3600');
    expect(readdirSync(join(root, 'backup'))).toEqual([]);
    expect(health().status).toBe(1);
  });
});
