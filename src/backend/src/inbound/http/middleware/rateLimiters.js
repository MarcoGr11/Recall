// IpRateLimiter і UserRateLimiter (табл. 2.11, SRS-NFR-SEC-08): лічильники в Redis,
// за його недоступності — у пам'яті процесу.
import { MemoryStore, rateLimit } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { DomainError } from '../../../core/errors/index.js';

/** @typedef {import('express-rate-limit').Store} Store */

/** Redis з переходом на пам'ять процесу при помилці сховища. @implements {Store} */
class FallbackStore {
  /** @param {Store} primary */
  constructor(primary) {
    this.primary = primary;
    this.fallback = new MemoryStore();
  }

  /** @param {import('express-rate-limit').Options} options */
  init(options) {
    // Redis може бути недоступним під час запуску: скрипт завантажиться повторно в increment.
    Promise.resolve(this.primary.init?.(options)).catch(() => {});
    this.fallback.init(options);
  }

  /** @param {'increment' | 'decrement' | 'resetKey'} method @param {string} key */
  async #call(method, key) {
    try {
      return await /** @type {any} */ (this.primary)[method](key);
    } catch {
      return /** @type {any} */ (this.fallback)[method](key);
    }
  }

  /** @param {string} key */
  increment(key) {
    return this.#call('increment', key);
  }

  /** @param {string} key */
  decrement(key) {
    return this.#call('decrement', key);
  }

  /** @param {string} key */
  resetKey(key) {
    return this.#call('resetKey', key);
  }
}

/** @type {import('express-rate-limit').Options['handler']} */
const handler = (req, _res, next) => {
  const reset = /** @type {any} */ (req).rateLimit?.resetTime;
  const retryAfter = reset ? Math.max(1, Math.ceil((reset.getTime() - Date.now()) / 1000)) : 60;
  next(new DomainError('rate-limited', { retryAfter }));
};

/**
 * Фабрика лімітерів з одним Redis-з'єднанням.
 * @param {import('ioredis').Redis | null} redis null — лише пам'ять процесу (тести)
 */
export function createRateLimiters(redis) {
  /**
   * @param {string} name
   * @param {number} limit
   * @param {number} windowMs
   * @param {'ip' | 'user'} [by]
   */
  const make = (name, limit, windowMs, by = 'ip') =>
    rateLimit({
      limit,
      windowMs,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler,
      ...(by === 'user' && { keyGenerator: (req) => /** @type {any} */ (req).user.id }),
      store: redis
        ? new FallbackStore(
            new RedisStore({
              prefix: `rl:${name}:`,
              sendCommand: (command, ...args) =>
                /** @type {Promise<any>} */ (redis.call(command, ...args)),
            }),
          )
        : new MemoryStore(),
    });

  const MIN = 60_000;
  const HOUR = 60 * MIN;
  return {
    ip: make('ip', 300, MIN),
    user: make('user', 100, MIN, 'user'),
    upload: make('upload', 20, HOUR, 'user'),
    // Ліміти за IP публічних операцій; ліміти за поштовою адресою і невдалі входи — AuthService.
    public: {
      login: make('login', 120, MIN),
      refresh: make('refresh', 120, MIN),
      register: make('register', 60, HOUR),
      emailRequest: make('email-request', 5, HOUR),
      tokenConfirm: make('token-confirm', 60, HOUR),
    },
  };
}

/** @typedef {ReturnType<typeof createRateLimiters>} RateLimiters */
/** @typedef {keyof RateLimiters['public']} PublicLimit */
