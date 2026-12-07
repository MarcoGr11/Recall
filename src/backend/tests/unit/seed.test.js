import { argon2Sync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/composition/seed.js';

describe('hashPassword (SRS-NFR-SEC-03)', () => {
  it('builds a verifiable Argon2id PHC string with the required parameters', () => {
    const phc = hashPassword('correct horse battery');
    const [, alg, v, params, salt, hash] = phc.split('$');
    expect([alg, v, params]).toEqual(['argon2id', 'v=19', 'm=19456,t=2,p=1']);
    const again = argon2Sync('argon2id', {
      message: 'correct horse battery',
      nonce: Buffer.from(salt, 'base64'),
      parallelism: 1,
      tagLength: 32,
      memory: 19456,
      passes: 2,
    });
    expect(again.toString('base64').replace(/=+$/, '')).toBe(hash);
    expect(Buffer.from(salt, 'base64')).toHaveLength(16);
  });
});
