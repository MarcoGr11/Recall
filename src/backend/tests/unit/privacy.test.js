// Модуль privacy: PrivacyService на підробках портів — порядок кроків видалення облікового
// запису, 403 і 409 до будь-яких змін, вихід з кімнат курсів після COMMIT (SRS-FUN-48).
import { describe, expect, it } from 'vitest';
import { DomainError } from '../../src/core/errors/index.js';
import { PrivacyService } from '../../src/core/modules/privacy/index.js';

const U = 'user-1';

/** @param {{ owns?: boolean, reauth?: () => Promise<void> }} [o] */
function setup({ owns = false, reauth = async () => {} } = {}) {
  /** @type {string[]} */ const log = [];
  const step =
    (/** @type {string} */ name, /** @type {unknown} */ value = undefined) =>
    async () => {
      log.push(name);
      return value;
    };
  const service = new PrivacyService(
    /** @type {any} */ ({
      reauthenticate: async () => {
        log.push('reauth');
        await reauth();
      },
      transactionManager: {
        run: async (/** @type {() => Promise<unknown>} */ fn) => {
          log.push('begin');
          const r = await fn();
          log.push('commit');
          return r;
        },
      },
      userRepository: {
        lockActive: step('lockUser', { id: U }),
        ownsCourses: step('ownsCourses', owns),
        pseudonymize: step('pseudonymize', ['c1', 'c2']),
      },
      revokeAccess: step('revokeAccess'),
      expireAttempts: step('expireAttempts'),
      refreshTokenRepository: { revokeAllForUser: step('revokeTokens') },
      auditLogRepository: {
        record: async (/** @type {any} */ e) => log.push(`audit:${e.action}:${e.entity}`),
      },
      courseRooms: {
        removeUser: (/** @type {string} */ c, /** @type {string} */ u) =>
          log.push(`leave:${c}:${u}`),
      },
    }),
  );
  return { service, log };
}

describe('PrivacyService.deleteAccount (SRS-FUN-48)', () => {
  it('reauthenticates, then expires attempts, revokes tokens, pseudonymizes, audits in one tx', async () => {
    const { service, log } = setup();
    await service.deleteAccount(U, 'pw');
    expect(log).toEqual([
      'reauth',
      'begin',
      'lockUser',
      'ownsCourses',
      'expireAttempts',
      'revokeTokens',
      'pseudonymize',
      'audit:delete:user',
      'commit',
      'revokeAccess',
      `leave:c1:${U}`,
      `leave:c2:${U}`,
    ]);
  });

  it('wrong password → 403 before the transaction', async () => {
    const { service, log } = setup({
      reauth: async () => {
        throw new DomainError('reauthentication-failed');
      },
    });
    await expect(service.deleteAccount(U, 'bad')).rejects.toMatchObject({
      type: 'reauthentication-failed',
    });
    expect(log).toEqual(['reauth']);
  });

  it('owner of a course → 409 owner-has-courses, nothing changed', async () => {
    const { service, log } = setup({ owns: true });
    await expect(service.deleteAccount(U, 'pw')).rejects.toMatchObject({
      type: 'owner-has-courses',
    });
    expect(log).toEqual(['reauth', 'begin', 'lockUser', 'ownsCourses']);
  });
});
