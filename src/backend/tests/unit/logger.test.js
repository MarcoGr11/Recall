import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/config/logger.js';

describe('logger redaction (CLAUDE.md §7, SRS-NFR-OBS-01)', () => {
  it('masks e-mails and redacts passwords and tokens', () => {
    const lines = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(JSON.parse(chunk.toString()));
        cb();
      },
    });
    const logger = createLogger({ name: 't' }, sink);
    logger.info({
      body: {
        email: 'student1@chnu.edu.ua',
        password: 'p4ssw0rd!',
        refreshToken: 'rt',
        code: '123456',
      },
      req: { headers: { authorization: 'Bearer abc' } },
    });
    const out = JSON.stringify(lines[0]);
    for (const secret of ['student1@', 'p4ssw0rd!', '"rt"', '123456', 'Bearer abc'])
      expect(out).not.toContain(secret);
    expect(lines[0].body.email).toBe('s***@chnu.edu.ua');
  });
});
