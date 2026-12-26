// Скрипт docker/uptime/check.sh (SRS-NFR-OBS-03) з підробленими docker і curl у PATH: лист
// оператору лише після двох невдач поспіль і один раз до відновлення; пароль SMTP не потрапляє
// в аргументи процесу.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = new URL('../../../../docker/uptime/check.sh', import.meta.url).pathname;
/** @type {string} */ let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'uptime-'));
  // docker: стан з файлу health-<service>; curl: HTTPS — код з файлу https, SMTP — запис листа.
  writeFileSync(
    join(dir, 'docker'),
    `#!/bin/sh\nf="${dir}/health-$(echo "$4" | sed 's/^recall-prod-//; s/-1$//')"\n[ -f "$f" ] && cat "$f" || exit 1\n`,
  );
  writeFileSync(
    join(dir, 'curl'),
    `#!/bin/sh
echo "$@" >> "${dir}/argv"
case "$*" in
  *-K*) cfg=$(echo "$*" | sed 's/.*-K \\([^ ]*\\).*/\\1/'); { cat "$cfg"; echo ---; cat; echo ===; } >> "${dir}/mail" ;;
  *) exit "$(cat "${dir}/https" 2>/dev/null || echo 0)" ;;
esac
`,
  );
  chmodSync(join(dir, 'docker'), 0o755);
  chmodSync(join(dir, 'curl'), 0o755);
  writeFileSync(join(dir, 'smtp_password'), 's3cret-smtp');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** @param {{ api?: string, worker?: string, backup?: string, https?: number }} state */
function run({ api = 'healthy', worker = 'healthy', backup = 'healthy', https = 0 }) {
  writeFileSync(join(dir, 'health-api'), api);
  writeFileSync(join(dir, 'health-worker'), worker);
  writeFileSync(join(dir, 'health-backup'), backup);
  writeFileSync(join(dir, 'https'), String(https));
  return spawnSync('sh', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      RECALL_DOMAIN: 'recall.example.org',
      OPERATOR_EMAIL: 'operator@example.org',
      SMTP_HOST: 'smtp.example.org',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD_FILE: join(dir, 'smtp_password'),
      SMTP_FROM: 'Recall <no-reply@example.org>',
      STATE_FILE: join(dir, 'state'),
    },
  });
}
const read = (/** @type {string} */ f) => {
  try {
    return readFileSync(join(dir, f), 'utf8');
  } catch {
    return '';
  }
};
const mails = () =>
  read('mail')
    .split('===')
    .filter((m) => m.trim());

describe('availability check (SRS-NFR-OBS-03)', () => {
  it('all healthy → exit 0, counter 0, no mail', () => {
    expect(run({}).status).toBe(0);
    expect(read('state').trim()).toBe('0');
    expect(mails()).toEqual([]);
  });

  it('two failures in a row → one mail; further failures do not repeat it until recovery', () => {
    expect(run({ worker: 'unhealthy' }).status).toBe(1);
    expect(mails()).toHaveLength(0);
    expect(run({ https: 7 }).status).toBe(1);
    expect(mails()).toHaveLength(1);
    expect(mails()[0]).toContain('https=unreachable;');
    expect(mails()[0]).toContain('url = "smtp://smtp.example.org:587"');
    expect(mails()[0]).toContain('mail-from = "no-reply@example.org"');
    expect(mails()[0]).toContain('mail-rcpt = "operator@example.org"');
    expect(mails()[0]).toContain('ssl-reqd');
    run({ api: 'starting' });
    expect(mails()).toHaveLength(1);

    expect(run({}).status).toBe(0);
    run({ api: 'unhealthy' });
    expect(mails()).toHaveLength(1);
    run({ api: 'unhealthy' });
    expect(mails()).toHaveLength(2);
    expect(mails()[1]).toContain('api=unhealthy;');
  });

  it('a stale backup → one mail that does not mask a service outage; a recreated container before its first copy is not a failure', () => {
    expect(run({ backup: 'starting' }).status).toBe(0);
    expect(run({ backup: 'unhealthy' }).status).toBe(1);
    expect(run({ backup: 'unhealthy' }).status).toBe(1);
    expect(mails()).toHaveLength(1);
    expect(mails()[0]).toContain('backup=unhealthy;');
    // Лист про копію вже надіслано, вона досі застаріла: відмова сервісу дає окремий лист.
    run({ backup: 'unhealthy', api: 'unhealthy' });
    expect(run({ backup: 'unhealthy', api: 'unhealthy' }).status).toBe(1);
    expect(mails()).toHaveLength(2);
    expect(mails()[1]).toContain('api=unhealthy;');
    expect(mails()[1]).not.toContain('backup=');
  });

  it('a missing container counts as a failure', () => {
    writeFileSync(join(dir, 'docker'), '#!/bin/sh\nexit 1\n');
    const res = run({});
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('api=missing; worker=missing;');
    expect(res.stderr).toContain('backup=missing;');
    expect(read('state').trim()).toBe('1');
  });

  it('the SMTP password never appears in curl arguments', () => {
    run({ https: 6 });
    run({ https: 6 });
    expect(mails()[0]).toContain('user = "mailer:s3cret-smtp"');
    expect(read('argv')).not.toContain('s3cret-smtp');
  });
});
