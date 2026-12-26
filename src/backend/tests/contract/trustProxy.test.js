// X-Forwarded-For приймається лише від адреси Reverse Proxy (BR-17, §2.4): клієнт, що звертається
// до API напряму, не обходить ліміт за IP зміною заголовка.
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../../src/inbound/http/app.js';
import { createTokenVerifier } from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createLogger } from '../../src/config/logger.js';
import { TEST_ENV } from '../helpers/app.js';
import { createTestCore } from '../helpers/core.js';

/** Кількість відповідей 429 на 301 запит, кожен з іншою адресою в заголовку. */
async function rejected(/** @type {string[] | undefined} */ trustProxy) {
  const app = await createApp({
    core: createTestCore(),
    logger: createLogger({ name: 'test', level: 'silent' }),
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(null),
    minAppVersion: '1.0.0',
    trustProxy,
  });
  const server = app.listen(0, '127.0.0.1');
  let n = 0;
  for (let i = 0; i < 301; i++) {
    const res = await request(server)
      .get('/api/v1/none')
      .set('X-Forwarded-For', `198.51.${i >> 8}.${i & 255}`);
    if (res.status === 429) n++;
  }
  server.close();
  return n;
}

it('direct client: forged X-Forwarded-For does not change the rate limit key', async () => {
  expect(await rejected(undefined)).toBe(1);
  expect(await rejected(['10.77.0.10'])).toBe(1); // довіряємо лише Caddy, а не цьому клієнту
});

it('request from the Reverse Proxy address: the client address from the header is used', async () => {
  expect(await rejected(['127.0.0.1'])).toBe(0);
});
