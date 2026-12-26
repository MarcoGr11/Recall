// RedisSessionRevocations (ISessionRevocations, §2.4 «Автентифікація і сесії»): мітки анульованих
// сесій діють, доки не спливе строк виданих access-токенів. Мітка завжди записується і в пам'ять
// процесу: за недоступності Redis перевірка виконується за нею, запити не відхиляються.
/** @typedef {import('../../core/ports/index.js').ISessionRevocations} ISessionRevocations */

/** Строк access-токена 900 с + допуск годинників 30 с (SRS-NFR-SEC-01), із запасом. */
const TTL_SECONDS = 960;

/** @implements {ISessionRevocations} */
export class RedisSessionRevocations {
  /** @type {Map<string, { at: number, until: number }>} */
  #local = new Map();

  /**
   * @param {import('ioredis').Redis | null} redis null — лише пам'ять процесу (тести)
   * @param {import('../../core/ports/index.js').ILogger} logger
   */
  constructor(redis, logger) {
    this.redis = redis;
    this.logger = logger;
  }

  /** @type {ISessionRevocations['revokeUser']} */
  revokeUser(userId) {
    return this.#mark(`revoked:user:${userId}`);
  }

  /** @type {ISessionRevocations['revokeSession']} */
  revokeSession(sessionId) {
    return this.#mark(`revoked:session:${sessionId}`);
  }

  /** @type {ISessionRevocations['isRevoked']} */
  async isRevoked({ id, sessionId, iat }) {
    const userKey = `revoked:user:${id}`;
    const sessionKey = `revoked:session:${sessionId}`;
    // Сесія після виходу не відновлюється; мітка користувача діє лише на видані до неї токени.
    if (this.#local.has(sessionKey)) return true;
    if (iat * 1000 < (this.#local.get(userKey)?.at ?? 0)) return true;
    if (!this.redis) return false;
    try {
      const [userAt, session] = await this.redis.mget(userKey, sessionKey);
      return session !== null || iat * 1000 < Number(userAt ?? 0);
    } catch {
      return false; // Redis недоступний: рішення — за мітками в пам'яті, перевіреними вище
    }
  }

  /** @param {string} key */
  async #mark(key) {
    const at = Date.now();
    for (const [k, v] of this.#local) if (v.until <= at) this.#local.delete(k);
    this.#local.set(key, { at, until: at + TTL_SECONDS * 1000 });
    try {
      await this.redis?.set(key, at, 'EX', TTL_SECONDS);
    } catch (err) {
      this.logger.warn(
        { err: /** @type {Error} */ (err).message },
        'session revocation kept in process memory only',
      );
    }
  }
}
