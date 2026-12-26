// RedisSessionRevocations: мітки анульованих сесій і резерв у пам'яті процесу за недоступності
// Redis (BR-16, §2.4) — рішення автора 26.12.2026.
import { describe, expect, it, vi } from 'vitest';
import { RedisSessionRevocations } from '../../src/outbound/session/redisSessionRevocations.js';

const now = () => Date.now() / 1000;
const down = () => ({
  set: vi.fn().mockRejectedValue(new Error('redis down')),
  mget: vi.fn().mockRejectedValue(new Error('redis down')),
});
const setup = (/** @type {any} */ redis) => {
  const logger = { warn: vi.fn(), error: vi.fn() };
  return { logger, store: new RedisSessionRevocations(redis, logger) };
};

describe('RedisSessionRevocations', () => {
  it('Redis down: revoked tokens are still rejected, others pass, no exception', async () => {
    const { store, logger } = setup(down());
    const old = { id: 'u1', sessionId: 's1', iat: now() - 1 };
    expect(await store.isRevoked(old)).toBe(false);
    await store.revokeUser('u1');
    await store.revokeSession('s2');
    expect(await store.isRevoked(old)).toBe(true);
    expect(await store.isRevoked({ id: 'u2', sessionId: 's2', iat: now() + 5 })).toBe(true);
    expect(await store.isRevoked({ id: 'u2', sessionId: 's3', iat: now() - 1 })).toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('user mark: a token issued later is valid, within the same second as well', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_100 });
    try {
      const { store } = setup(null);
      await store.revokeUser('u1');
      expect(await store.isRevoked({ id: 'u1', sessionId: 's', iat: 1_800_000_000.05 })).toBe(true);
      expect(await store.isRevoked({ id: 'u1', sessionId: 's', iat: 1_800_000_000.2 })).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mark lives longer than the access token (900 s + 30 s clock tolerance)', async () => {
    const redis = { set: vi.fn().mockResolvedValue('OK'), mget: vi.fn() };
    await setup(redis).store.revokeUser('u1');
    const [key, , , ttl] = redis.set.mock.calls[0];
    expect(key).toBe('revoked:user:u1');
    expect(ttl).toBeGreaterThanOrEqual(930);
  });
});
