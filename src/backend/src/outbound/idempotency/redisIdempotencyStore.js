// RedisIdempotencyStore (IIdempotencyStore, §2.5.2): ключ клієнта Idempotency-Key у Redis
// 24 год з хешем тіла і станом pending → done (ідентифікатори створених задач).
/** @typedef {import('../../core/ports/index.js').IIdempotencyStore} IIdempotencyStore */

const TTL_SECONDS = 24 * 60 * 60;

/** @implements {IIdempotencyStore} */
export class RedisIdempotencyStore {
  /** @param {import('ioredis').Redis} redis */
  constructor(redis) {
    this.redis = redis;
  }

  /** @param {string} key */
  #key = (key) => `idempotency:${key}`;

  /** @type {IIdempotencyStore['begin']} */
  async begin(key, bodyHash) {
    const pending = JSON.stringify({ h: bodyHash, s: 'pending' });
    if (await this.redis.set(this.#key(key), pending, 'EX', TTL_SECONDS, 'NX'))
      return { state: 'new' };
    const raw = await this.redis.get(this.#key(key));
    if (!raw) return this.begin(key, bodyHash); // ключ щойно звільнено
    const v = JSON.parse(raw);
    if (v.h !== bodyHash) return { state: 'mismatch' };
    return v.s === 'done' ? { state: 'done', result: v.r } : { state: 'in-progress' };
  }

  /** @type {IIdempotencyStore['complete']} */
  async complete(key, bodyHash, result) {
    await this.redis.set(
      this.#key(key),
      JSON.stringify({ h: bodyHash, s: 'done', r: result }),
      'EX',
      TTL_SECONDS,
    );
  }

  /** @type {IIdempotencyStore['release']} */
  async release(key) {
    await this.redis.del(this.#key(key));
  }
}
