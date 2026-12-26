// IpRateLimiter і UserRateLimiter (табл. 2.11, SRS-NFR-SEC-08): лічильники в Redis,
// за його недоступності — у пам'яті процесу. Ліміти за поштовою адресою, невдалі входи і
// невдалі приєднання за кодом запрошення — тут само (§2.4 «Обмеження ресурсів»); ключ
// ліміту за адресою — SHA-256 адреси, а не сама адреса.
import { createHash } from 'node:crypto';
import { ipKeyGenerator, MemoryStore, rateLimit } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { DomainError } from '../../../core/errors/index.js';

/** @typedef {import('express-rate-limit').Store} Store */

/** Redis з переходом на пам'ять процесу при помилці сховища. @implements {Store} */
class FallbackStore {
  /** @param {Store} primary */
  constructor(primary) {
    this.primary = primary;
    // Префікс лімітера: express-rate-limit розрізняє за ним сховища різних лімітерів.
    this.prefix = /** @type {any} */ (primary).prefix;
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
 * Адреса облікового запису (accountEmail) або адреса з тіла запиту до валідації; null — ліміт не
 * застосовується.
 */
const bodyEmail = (/** @type {import('express').Request} */ req) => {
  const email = /** @type {any} */ (req).accountEmail ?? req.body?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : null;
};
const emailKey = (/** @type {import('express').Request} */ req) =>
  createHash('sha256')
    .update(bodyEmail(req) ?? '')
    .digest('hex');

/** @type {Partial<import('express-rate-limit').Options>} */
const BY_EMAIL = { keyGenerator: emailKey, skip: (req) => bodyEmail(req) === null };
/**
 * Невдалі входи і повторні автентифікації: лічильник зменшується після відповіді, крім 401 входу
 * і 403 reauthentication-failed, тому рахуються лише невірні паролі, у тому числі для
 * незареєстрованих адрес.
 * @type {Partial<import('express-rate-limit').Options>}
 */
const FAILED_ONLY = {
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) =>
    res.statusCode !== 401 && res.locals.problemType !== 'reauthentication-failed',
};

/**
 * Невдалі приєднання за кодом запрошення (422): захист від перебору кодів (SRS-NFR-SEC-08).
 * @type {Partial<import('express-rate-limit').Options>}
 */
const FAILED_JOIN = {
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 422,
};

/**
 * Адреса поточного користувача для лімітів невірного пароля: операції повторної автентифікації
 * рахуються тими самими лічильниками за адресою, що й вхід (SRS-NFR-SEC-08, BR-15).
 * @param {Pick<import('../../../core/modules/identity/index.js').AuthService, 'getProfile'>} authService
 * @returns {import('express').RequestHandler}
 */
export const accountEmail = (authService) => async (req, _res, next) => {
  const r = /** @type {any} */ (req);
  r.accountEmail = (await authService.getProfile(r.user.id)).email;
  next();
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
   * @param {'ip' | 'user' | Partial<import('express-rate-limit').Options>} [by]
   */
  const make = (name, limit, windowMs, by = 'ip') =>
    rateLimit({
      limit,
      windowMs,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler,
      ...(by === 'user' && { keyGenerator: (req) => /** @type {any} */ (req).user.id }),
      ...(typeof by === 'object' && by),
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
  const failedPassword = [
    make('login-fail-ip-email', 5, MIN, {
      ...BY_EMAIL,
      ...FAILED_ONLY,
      keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? '')}:${emailKey(req)}`,
    }),
    make('login-fail-email', 100, HOUR, { ...BY_EMAIL, ...FAILED_ONLY }),
  ];
  return {
    failedPassword, // вхід і операції повторної автентифікації — спільні лічильники
    ip: make('ip', 300, MIN),
    user: make('user', 100, MIN, 'user'),
    upload: make('upload', 20, HOUR, 'user'),
    // Ліміти публічних операцій: за IP, за поштовою адресою і невдалі входи (SRS-NFR-SEC-08).
    public: {
      login: [make('login', 120, MIN), ...failedPassword],
      refresh: [make('refresh', 120, MIN)],
      // Ліміт за адресою діє для нової і наявної адреси однаково: не більше 5 листів/год
      // від реєстрації, у тому числі «обліковий запис уже існує».
      register: [make('register', 60, HOUR), make('register-email', 5, HOUR, BY_EMAIL)],
      // Спільний для повторного листа підтвердження і запиту відновлення пароля.
      emailRequest: [
        make('email-request', 5, HOUR),
        make('email-request-email', 5, HOUR, BY_EMAIL),
      ],
      tokenConfirm: [make('token-confirm', 60, HOUR)],
    },
    // Ліміти автентифікованих операцій після UserRateLimiter (SRS-NFR-SEC-08).
    authenticated: {
      join: [
        make('join-fail-user', 10, HOUR, {
          ...FAILED_JOIN,
          keyGenerator: (req) => /** @type {any} */ (req).user.id,
        }),
        make('join-fail-ip', 50, HOUR, FAILED_JOIN),
      ],
    },
  };
}

/** @typedef {ReturnType<typeof createRateLimiters>} RateLimiters */
/** @typedef {keyof RateLimiters['public']} PublicLimit */
/** @typedef {keyof RateLimiters['authenticated']} UserLimit */
