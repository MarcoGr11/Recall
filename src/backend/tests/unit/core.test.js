import { describe, expect, it } from 'vitest';
import { createTestCore } from '../helpers/core.js';
import { HEALTH_TIMEOUT_MS, HealthService } from '../../src/core/modules/platform/index.js';

describe('createCore', () => {
  it('wires every module of table 2.2', () => {
    expect(Object.keys(createTestCore()).sort()).toEqual([
      'courses',
      'generation',
      'identity',
      'monitoring',
      'platform',
      'privacy',
      'scheduling',
      'testing',
    ]);
  });

  it('HealthService reports each dependency separately (SRS-NFR-OBS-02)', async () => {
    const fail = async () => Promise.reject(new Error('down'));
    const up = createTestCore().platform.healthService;
    expect(await up.check()).toEqual({ db: 'up', queue: 'up' });
    const noQueue = createTestCore({ jobQueue: { enqueue: fail, ping: fail } });
    expect(await noQueue.platform.healthService.check()).toEqual({ db: 'up', queue: 'down' });
    const noDb = createTestCore({ transactionManager: { run: fail, ping: fail } });
    expect(await noDb.platform.healthService.check()).toEqual({ db: 'down', queue: 'up' });
  });

  it('HealthService: a dependency that does not answer is down after the timeout (BR-30)', async () => {
    const never = () => new Promise(() => {});
    const ok = async () => {};
    const hung = new HealthService(
      /** @type {any} */ ({ transactionManager: { ping: never }, jobQueue: { ping: ok } }),
      50,
    );
    expect(await hung.check()).toEqual({ db: 'down', queue: 'up' });
    expect(HEALTH_TIMEOUT_MS).toBeLessThan(3000); // healthcheck docker — 3 с
  });
});
