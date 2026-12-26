// Модуль identity: правила пароля і Argon2id (SRS-NFR-SEC-03), доменна логіка AuthService
// на підробках портів (без PostgreSQL). Ротацію, одноразовість токенів і гонки на реальній
// БД перевіряє tests/integration/auth.test.js.
import { argon2Sync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AuthService, TERMS_VERSION } from '../../src/core/modules/identity/index.js';
import {
  hashPassword,
  isCommonPassword,
  passwordLength,
  Semaphore,
  verifyPassword,
} from '../../src/core/modules/identity/passwords.js';

describe('password rules (SRS-NFR-SEC-03)', () => {
  it('counts length in characters after NFKC', () => {
    expect(passwordLength('😀'.repeat(10))).toBe(10); // 20 одиниць UTF-16
    expect(passwordLength('ﬁ')).toBe(2); // лігатура → «fi»
  });

  it('rejects passwords from the common list, also after NFKC', () => {
    expect(isCommonPassword('qwertyuiop')).toBe(true);
    expect(isCommonPassword('ｑｗｅｒｔｙｕｉｏｐ')).toBe(true); // повноширинні символи
    expect(isCommonPassword('Kv9#plume-river')).toBe(false);
  });

  it('builds an Argon2id PHC string that an independent call reproduces', async () => {
    const phc = await hashPassword('correct horse battery');
    const [, alg, v, params, salt, hash] = phc.split('$');
    expect([alg, v, params]).toEqual(['argon2id', 'v=19', 'm=19456,t=2,p=1']);
    expect(Buffer.from(salt, 'base64')).toHaveLength(16);
    const again = argon2Sync('argon2id', {
      message: 'correct horse battery',
      nonce: Buffer.from(salt, 'base64'),
      parallelism: 1,
      tagLength: 32,
      memory: 19456,
      passes: 2,
    });
    expect(again.toString('base64').replace(/=+$/, '')).toBe(hash);
  });

  it('verifies, rejects a wrong password and flags outdated parameters for rehash', async () => {
    const phc = await hashPassword('correct horse battery');
    expect(await verifyPassword('correct horse battery', phc)).toEqual({
      ok: true,
      needsRehash: false,
    });
    expect((await verifyPassword('wrong horse battery', phc)).ok).toBe(false);
    const nonce = Buffer.alloc(16, 7);
    const old = argon2Sync('argon2id', {
      message: 'pw',
      nonce,
      parallelism: 1,
      tagLength: 32,
      memory: 8192,
      passes: 1,
    });
    const b64 = (/** @type {Buffer} */ b) => b.toString('base64').replace(/=+$/, '');
    const oldPhc = `$argon2id$v=19$m=8192,t=1,p=1$${b64(nonce)}$${b64(old)}`;
    expect(await verifyPassword('pw', oldPhc)).toEqual({ ok: true, needsRehash: true });
    expect(await verifyPassword('pw', 'not-a-phc')).toEqual({ ok: false, needsRehash: false });
  });
});

describe('Semaphore (4 Argon2id computations, queue 50, then 503)', () => {
  it('runs at most `limit` tasks, queues up to `queueMax`, rejects the rest with 503', async () => {
    const sem = new Semaphore(4, 50);
    let active = 0;
    let peak = 0;
    /** @type {(() => void)[]} */
    const release = [];
    const task = () =>
      sem.run(async () => {
        peak = Math.max(peak, ++active);
        await new Promise((r) => release.push(() => r(undefined)));
        active--;
      });
    const running = Array.from({ length: 54 }, task);
    await expect(task()).rejects.toMatchObject({ type: 'service-unavailable', retryAfter: 1 });
    while (release.length || active) {
      release.splice(0).forEach((r) => r());
      await new Promise((r) => setImmediate(r));
    }
    await Promise.all(running);
    expect(peak).toBe(4);
    expect(sem.active).toBe(0);
  });
});

/** AuthService на підробках: користувач у пам'яті, токени й аудит — лише фіксуються. */
function setup(/** @type {Record<string, any>} */ user = {}) {
  const row = {
    id: 'u1',
    email: 'a@chnu.edu.ua',
    display_name: 'A',
    email_verified_at: new Date(),
    terms_version: TERMS_VERSION,
    terms_accepted_at: new Date('2026-11-24T09:15:00Z'),
    created_at: new Date('2026-11-24T09:15:00Z'),
    password_hash: '',
    ...user,
  };
  const mails = /** @type {any[]} */ ([]);
  const deps = {
    transactionManager: { run: (/** @type {any} */ fn) => fn(), ping: async () => {} },
    userRepository: {
      findByEmail: vi.fn(async (/** @type {string} */ e) =>
        row.id && e.toLowerCase() === row.email ? row : undefined,
      ),
      findById: vi.fn(async () => (row.id ? row : undefined)),
      insertIfAbsent: vi.fn(async () => (row.id ? undefined : 'new-id')),
      setPasswordHash: vi.fn(async (_id, h) => void (row.password_hash = h)),
      acceptTerms: vi.fn(async (_id, v) => void (row.terms_version = v)),
      markEmailVerified: vi.fn(),
    },
    emailTokenRepository: {
      insert: vi.fn(),
      deleteUnused: vi.fn(),
      findForUpdate: vi.fn(),
      markUsed: vi.fn(),
    },
    refreshTokenRepository: {
      insert: vi.fn(async () => 'rt1'),
      findForUpdate: vi.fn(),
      markRotated: vi.fn(),
      revokeFamily: vi.fn(),
      revokeAllForUser: vi.fn(),
      findFamily: vi.fn(),
    },
    auditLogRepository: { record: vi.fn() },
    mailSender: { send: vi.fn(async (/** @type {any} */ m) => void mails.push(m)) },
    logger: { warn: vi.fn() },
    accessTokenIssuer: { issue: () => 'a.b.c' },
    allowedEmailDomains: ['chnu.edu.ua'],
    publicBaseUrl: 'https://recall.local',
  };
  return { service: new AuthService(/** @type {any} */ (deps)), deps, row, mails };
}
const flushMail = () => new Promise((r) => setImmediate(r));
const REGISTER = {
  email: 'a@chnu.edu.ua',
  password: 'Kv9#plume-river',
  displayName: 'A',
  termsVersion: TERMS_VERSION,
};

describe('AuthService.register (SRS-FUN-01, SRS-FUN-82)', () => {
  it.each([
    [{ email: 'a@gmail.com' }, 'email-domain-not-allowed'],
    [{ termsVersion: '2025-01' }, 'terms-version-mismatch'],
    [{ password: 'qwertyuiop' }, 'password-too-common'],
  ])('%o → 422 %s before any lookup', async (patch, type) => {
    const { service, deps } = setup({ id: undefined });
    await expect(service.register({ ...REGISTER, ...patch })).rejects.toMatchObject({ type });
    expect(deps.userRepository.insertIfAbsent).not.toHaveBeenCalled();
  });

  it('accepts the allowed domain case-insensitively and mails a verification link', async () => {
    const { service, mails, deps } = setup({ id: undefined });
    await service.register({ ...REGISTER, email: 'New@CHNU.edu.ua' });
    expect(mails).toHaveLength(0); // лист — після відповіді
    await flushMail();
    expect(mails[0].subject).toBe('Recall: підтвердження пошти');
    expect(mails[0].text).toMatch(/https:\/\/recall\.local\/verify-email#token=[\w-]{43}\n/);
    expect(deps.emailTokenRepository.insert).toHaveBeenCalledWith(
      'verification',
      expect.objectContaining({ userId: 'new-id' }),
    );
  });

  it('existing verified address: account unchanged, «already exists» mail with reset link', async () => {
    const { service, mails, deps } = setup();
    await service.register(REGISTER);
    await flushMail();
    expect(deps.userRepository.setPasswordHash).not.toHaveBeenCalled();
    expect(mails[0].subject).toBe('Recall: обліковий запис уже існує');
    expect(mails[0].text).toContain('https://recall.local/reset-password#token=');
    expect(mails[0].text).toContain('Якщо це були не ви — проігноруйте цей лист.');
  });

  it('existing unverified address: «already exists» mail with a new verification link', async () => {
    const { service, mails } = setup({ email_verified_at: null });
    await service.register(REGISTER);
    await flushMail();
    expect(mails[0].subject).toBe('Recall: обліковий запис уже існує');
    expect(mails[0].text).toContain('/verify-email#token=');
  });

  it('mail failure is logged without the token and does not fail the request', async () => {
    const { service, deps } = setup({ id: undefined });
    deps.mailSender.send.mockRejectedValueOnce(new Error('smtp down'));
    await service.register(REGISTER);
    await flushMail();
    await flushMail();
    expect(deps.logger.warn).toHaveBeenCalledWith(
      { err: 'smtp down', subject: 'Recall: підтвердження пошти' },
      'mail failed',
    );
  });
});

describe('AuthService.login (SRS-FUN-02)', () => {
  it('unknown address and wrong password → the same 401', async () => {
    const { service, row } = setup();
    row.password_hash = await hashPassword('right-password-1');
    await expect(
      service.login({ email: 'x@chnu.edu.ua', password: 'right-password-1' }),
    ).rejects.toMatchObject({ type: 'invalid-credentials' });
    await expect(service.login({ email: row.email, password: 'wrong' })).rejects.toMatchObject({
      type: 'invalid-credentials',
    });
  });

  it('unverified email: wrong password → 401, right password → 403', async () => {
    const { service, row } = setup({ email_verified_at: null });
    row.password_hash = await hashPassword('right-password-1');
    await expect(service.login({ email: row.email, password: 'wrong' })).rejects.toMatchObject({
      type: 'invalid-credentials',
    });
    await expect(
      service.login({ email: row.email, password: 'right-password-1' }),
    ).rejects.toMatchObject({ type: 'email-not-verified' });
  });

  it('issues a token pair; refresh token is 43 base64url chars, only its hash is stored', async () => {
    const { service, row, deps } = setup();
    row.password_hash = await hashPassword('right-password-1');
    const pair = await service.login({ email: row.email, password: 'right-password-1' });
    expect(pair).toMatchObject({ tokenType: 'Bearer', expiresIn: 900, refreshExpiresIn: 2592000 });
    expect(pair.refreshToken).toMatch(/^[\w-]{43}$/);
    const stored = /** @type {any} */ (deps.refreshTokenRepository.insert.mock.calls)[0][0];
    expect(stored.tokenHash).toHaveLength(32);
    expect(stored.tokenHash.toString('base64url')).not.toBe(pair.refreshToken);
    const days = (stored.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeCloseTo(30, 1);
  });
});

describe('AuthService terms of use (SRS-FUN-82)', () => {
  it('current version in the token → no database query (BR-25)', async () => {
    const { service, deps } = setup();
    deps.userRepository.findById.mockClear();
    await service.assertTermsAccepted({ id: 'u1', termsVersion: TERMS_VERSION });
    expect(deps.userRepository.findById).not.toHaveBeenCalled();
    await service.assertTermsAccepted({ id: 'u1', termsVersion: '2025-01' }); // прийнято пізніше
    expect(deps.userRepository.findById).toHaveBeenCalledOnce();
  });

  it('older accepted version → 403 terms-not-accepted; deleted user → 401', async () => {
    const { service, row } = setup({ terms_version: '2025-01' });
    await expect(service.assertTermsAccepted({ id: 'u1' })).rejects.toMatchObject({
      type: 'terms-not-accepted',
    });
    row.id = /** @type {any} */ (undefined);
    await expect(service.assertTermsAccepted({ id: 'u1' })).rejects.toMatchObject({
      type: 'unauthorized',
    });
  });

  it('re-accepting the current version keeps the time; another version → 422', async () => {
    const { service, deps } = setup();
    const profile = await service.acceptTerms('u1', TERMS_VERSION);
    expect(profile.termsAcceptedAt).toBe('2026-11-24T09:15:00.000Z');
    expect(deps.userRepository.acceptTerms).not.toHaveBeenCalled();
    await expect(service.acceptTerms('u1', '2099-01')).rejects.toMatchObject({
      type: 'terms-version-mismatch',
    });
  });
});
