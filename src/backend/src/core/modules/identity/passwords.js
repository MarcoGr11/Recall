// Паролі (§2.4 «Автентифікація і сесії», SRS-NFR-SEC-03): Argon2id вбудованого node:crypto
// (13-TBD, 07.12.2026), формат PHC, нормалізація NFKC, перелік поширених паролів,
// не більше 4 обчислень одночасно з чергою до 50 запитів, далі 503.
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DomainError } from '../../errors/index.js';

/** Параметри RFC 9106 / OWASP: m = 19 456 KiB, t = 2, p = 1, сіль 16 байт, хеш 32 байти. */
export const ARGON2_PARAMS = Object.freeze({ memory: 19456, passes: 2, parallelism: 1 });
const SALT_BYTES = 16;
const TAG_BYTES = 32;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

/** Нормалізація NFKC; довжина рахується в символах (code points), а не UTF-16. */
export const normalizePassword = (/** @type {string} */ p) => p.normalize('NFKC');
export const passwordLength = (/** @type {string} */ p) => [...normalizePassword(p)].length;

// Перелік SecLists xato-net-10-million-passwords-100000 (MIT, [5_references.md]); у файлі лише
// записи довжиною 10…128 після NFKC — коротші й довші відхиляє валідація ще до перевірки.
const COMMON = new Set(
  readFileSync(new URL('./common-passwords.txt', import.meta.url), 'utf8').split('\n'),
);
export const isCommonPassword = (/** @type {string} */ p) => COMMON.has(normalizePassword(p));

/** Семафор: limit одночасних задач, черга до queueMax, далі 503 service-unavailable. */
export class Semaphore {
  /** @param {number} limit @param {number} queueMax */
  constructor(limit, queueMax) {
    this.limit = limit;
    this.queueMax = queueMax;
    this.active = 0;
    /** @type {(() => void)[]} */
    this.queue = [];
  }

  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  async run(fn) {
    if (this.active >= this.limit) {
      if (this.queue.length >= this.queueMax)
        throw new DomainError('service-unavailable', { retryAfter: 1 });
      await new Promise((resolve) => this.queue.push(() => resolve(undefined)));
    } else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}

const semaphore = new Semaphore(4, 50);

/** @param {string} password @param {Buffer} nonce @param {{ memory: number, passes: number, parallelism: number }} params */
const derive = (password, nonce, params) =>
  semaphore.run(
    () =>
      new Promise((resolve, reject) =>
        argon2(
          'argon2id',
          { message: normalizePassword(password), nonce, tagLength: TAG_BYTES, ...params },
          (err, key) => (err ? reject(err) : resolve(key)),
        ),
      ),
  );

const b64 = (/** @type {Buffer} */ b) => b.toString('base64').replace(/=+$/, '');

/** Рядок PHC `$argon2id$v=19$m=…,t=…,p=…$salt$hash`. @param {string} password */
export async function hashPassword(password) {
  const nonce = randomBytes(SALT_BYTES);
  const key = await derive(password, nonce, ARGON2_PARAMS);
  const { memory: m, passes: t, parallelism: p } = ARGON2_PARAMS;
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${b64(nonce)}$${b64(key)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/**
 * Перевірка пароля за рядком PHC; needsRehash — параметри хешу застаріли (SRS-NFR-SEC-03).
 * @param {string} password @param {string} phc
 * @returns {Promise<{ ok: boolean, needsRehash: boolean }>}
 */
export async function verifyPassword(password, phc) {
  const m = PHC.exec(phc);
  if (!m) return { ok: false, needsRehash: false };
  const params = { memory: Number(m[1]), passes: Number(m[2]), parallelism: Number(m[3]) };
  const expected = Buffer.from(m[5], 'base64');
  const key = /** @type {Buffer} */ (await derive(password, Buffer.from(m[4], 'base64'), params));
  const ok = key.length === expected.length && timingSafeEqual(key, expected);
  const needsRehash =
    params.memory !== ARGON2_PARAMS.memory ||
    params.passes !== ARGON2_PARAMS.passes ||
    params.parallelism !== ARGON2_PARAMS.parallelism ||
    expected.length !== TAG_BYTES;
  return { ok, needsRehash };
}
