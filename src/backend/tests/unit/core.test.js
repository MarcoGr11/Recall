import { describe, expect, it } from 'vitest';
import { createTestCore } from '../helpers/core.js';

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

  it('business operations are explicit stubs until implemented', async () => {
    const { generation } = createTestCore();
    await expect(
      generation.generationJobService.create(
        'u',
        'c',
        { type: 'mock_questions' },
        { idempotencyKey: 'k' },
      ),
    ).rejects.toMatchObject({ type: 'not-implemented' });
  });
});
