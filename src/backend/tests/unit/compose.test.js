// Конфігурація Docker Compose: вимоги, які не перевіряє код застосунку.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const compose = (/** @type {string} */ path) =>
  parse(readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8'), { merge: true });

describe.each(['docker-compose.yml', 'docker/docker-compose.prod.yml'])('%s', (path) => {
  it('BR-22: worker may finish a 60 s Claude API call before SIGKILL', () => {
    expect(compose(path).services.worker.stop_grace_period).toBe('75s');
  });
});

describe('docker/docker-compose.prod.yml: backup and storage', () => {
  const { backup, worker } = compose('docker/docker-compose.prod.yml').services;

  it('BR-31: the backup container has an archive-age healthcheck', () => {
    expect(backup.healthcheck.test).toEqual(['CMD', '/usr/local/bin/healthcheck.sh']);
  });

  it('BR-12: the worker can delete files of purged courses', () => {
    expect(worker.volumes).toContain('files:/data/files');
  });
});
