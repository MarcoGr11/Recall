// Модуль courses: правила (коди запрошення, завершеність курсу, Europe/Kyiv) і інваріанти
// сервісів на підробках портів — один owner, owner не виходить і не виключається без передачі
// власності, одноразовість коду co_instructor, порядок кроків транзакцій (SRS-FUN-03…06,
// SRS-FUN-58, SRS-FUN-65…67, SRS-FUN-69).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomainError } from '../../src/core/errors/index.js';
import {
  AccessPolicyService,
  ContentAuditLog,
  CourseService,
  InvitationService,
} from '../../src/core/modules/courses/index.js';
import {
  generateInviteCode,
  INVITE_ALPHABET,
  inviteExpiry,
  isCourseCompleted,
  isInviteUsable,
  kyivToday,
} from '../../src/core/modules/courses/rules.js';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const DAY = 86_400_000;
const C = 'course-1';

afterEach(() => vi.useRealTimers());

describe('invite code rules (SRS-FUN-04, SRS-FUN-05)', () => {
  it('8 characters from the alphabet without I, O, 0, 1', () => {
    expect(INVITE_ALPHABET).toHaveLength(32);
    expect(INVITE_ALPHABET).not.toMatch(/[IO01]/);
    for (let i = 0; i < 200; i++) expect(generateInviteCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });

  it('expiry: student 7 days by default, up to 30; co_instructor 2 days, more → 400', () => {
    expect(inviteExpiry('student', undefined, NOW).getTime() - NOW.getTime()).toBe(7 * DAY);
    expect(inviteExpiry('student', 30, NOW).getTime() - NOW.getTime()).toBe(30 * DAY);
    expect(inviteExpiry('co_instructor', undefined, NOW).getTime() - NOW.getTime()).toBe(2 * DAY);
    expect(inviteExpiry('co_instructor', 1, NOW).getTime() - NOW.getTime()).toBe(DAY);
    expect(() => inviteExpiry('co_instructor', 3, NOW)).toThrow(
      expect.objectContaining({ type: 'validation-error' }),
    );
  });

  it('usable: not revoked, not expired, one-time co_instructor code not used', () => {
    const base = {
      role: /** @type {const} */ ('student'),
      expires_at: new Date(NOW.getTime() + DAY),
      revoked_at: null,
      used_at: null,
    };
    expect(isInviteUsable(base, NOW)).toBe(true);
    expect(isInviteUsable({ ...base, revoked_at: NOW }, NOW)).toBe(false);
    expect(isInviteUsable({ ...base, expires_at: NOW }, NOW)).toBe(false);
    const co = { ...base, role: /** @type {const} */ ('co_instructor') };
    expect(isInviteUsable(co, NOW)).toBe(true);
    expect(isInviteUsable({ ...co, used_at: NOW }, NOW)).toBe(false);
  });
});

describe('course completion (SRS-FUN-58)', () => {
  it('«today» is the Europe/Kyiv date, not UTC', () => {
    expect(kyivToday(new Date('2026-12-07T21:59:00Z'))).toBe('2026-12-07');
    expect(kyivToday(new Date('2026-12-07T22:00:00Z'))).toBe('2026-12-08'); // UTC+2 взимку
    expect(kyivToday(new Date('2026-07-01T21:00:00Z'))).toBe('2026-07-02'); // UTC+3 влітку
  });

  it.each([
    [0, null, false, 'no control events — active'],
    [1, '2026-12-06', true, 'all events before today'],
    [2, '2026-12-07', false, 'an event today'],
    [3, '2026-12-20', false, 'a future event'],
  ])('%i events, last %s → %s (%s)', (eventCount, lastEventDate, completed, _why) => {
    expect(isCourseCompleted({ eventCount, lastEventDate }, '2026-12-07')).toBe(completed);
  });
});

/**
 * Підробка ICourseRepository у пам'яті: курси, учасники, коди.
 * @param {{ members?: Record<string, string>, deleted?: boolean, codes?: any[] }} [seed]
 */
function fakeRepo({ members = {}, deleted = false, codes = [] } = {}) {
  const m = new Map(Object.entries(members));
  const calls = /** @type {string[]} */ ([]);
  const repo = {
    m,
    calls,
    codes,
    access: async (/** @type {string} */ _c, /** @type {string} */ u) =>
      deleted ? undefined : { role: m.get(u) ?? null },
    lock: async () => (deleted ? undefined : { id: C, title: 'Бази даних' }),
    memberRole: async (/** @type {string} */ _c, /** @type {string} */ u) => m.get(u),
    setRole: async (/** @type {string} */ _c, /** @type {string} */ u, /** @type {string} */ r) => {
      // Частковий унікальний індекс: другий owner у курсі — помилка.
      if (r === 'owner' && [...m.values()].includes('owner')) throw new Error('owner_key');
      m.set(u, r);
    },
    removeMember: async (/** @type {string} */ _c, /** @type {string} */ u) => {
      calls.push(`removeMember:${u}`);
      m.delete(u);
    },
    addMember: async (/** @type {any} */ x) => {
      m.set(x.userId, x.role);
      return NOW;
    },
    softDelete: async () => void calls.push('softDelete'),
    revokeAllInviteCodes: async () => void calls.push('revokeAllInviteCodes'),
    courseIdByInviteCode: async (/** @type {string} */ code) =>
      codes.find((c) => c.code === code)?.course_id,
    findInviteCodeForUpdate: async (/** @type {string} */ code) =>
      codes.find((c) => c.code === code),
    markInviteCodeUsed: async (/** @type {string} */ id) => {
      calls.push(`markUsed:${id}`);
    },
    insertInviteCode: vi.fn(),
    revokeInviteCode: async () => false,
  };
  return repo;
}

/** @param {ReturnType<typeof fakeRepo>} repo @param {Record<string, any>} [extra] */
function services(repo, extra = {}) {
  const order = /** @type {string[]} */ ([]);
  const audit = /** @type {any[]} */ ([]);
  const deps = /** @type {any} */ ({
    courseRepository: repo,
    userRepository: { lockActive: async (/** @type {string} */ id) => ({ id }) },
    expireAttempts: async (/** @type {any} */ f) => {
      order.push(`expire:${f.userId ?? '*'}`);
    },
    transactionManager: {
      run: async (/** @type {() => any} */ fn) => {
        order.push('BEGIN');
        const r = await fn();
        order.push('COMMIT');
        return r;
      },
    },
    contentAuditLog: new ContentAuditLog({
      auditLogRepository: { record: async (/** @type {any} */ e) => void audit.push(e) },
    }),
    courseRooms: {
      closeCourse: (/** @type {string} */ c) => order.push(`closeCourse:${c}`),
      removeUser: (/** @type {string} */ _c, /** @type {string} */ u) =>
        order.push(`removeUser:${u}`),
    },
    reauthenticate: async () => {},
    ...extra,
  });
  return {
    courses: new CourseService(deps),
    invitations: new InvitationService(deps),
    order,
    audit,
  };
}

describe('AccessPolicyService (SRS-NFR-SEC-05, SRS-FUN-66)', () => {
  it('deleted or missing course → 404; not a member → null (guard answers 403)', async () => {
    const gone = new AccessPolicyService({
      courseRepository: /** @type {any} */ (fakeRepo({ deleted: true })),
    });
    await expect(gone.roleInCourse('u', C)).rejects.toMatchObject({ type: 'not-found' });
    const p = new AccessPolicyService({
      courseRepository: /** @type {any} */ (fakeRepo({ members: { u: 'student' } })),
    });
    expect(await p.roleInCourse('u', C)).toBe('student');
    expect(await p.roleInCourse('x', C)).toBeNull();
  });
});

describe('membership invariants (SRS-FUN-06, SRS-FUN-67, SRS-FUN-69)', () => {
  it('owner cannot leave (409) and cannot be removed (409); membership kept', async () => {
    const repo = fakeRepo({ members: { o: 'owner', s: 'student' } });
    const { courses } = services(repo);
    await expect(courses.leaveCourse('o', C)).rejects.toMatchObject({ type: 'owner-cannot-leave' });
    await expect(courses.removeMember('o', C, 'o')).rejects.toMatchObject({
      type: 'owner-cannot-be-removed',
    });
    expect(repo.m.get('o')).toBe('owner');
  });

  it('leave: not a member or deleted course → 404', async () => {
    const { courses } = services(fakeRepo({ members: { o: 'owner' } }));
    await expect(courses.leaveCourse('x', C)).rejects.toMatchObject({ type: 'not-found' });
    const gone = services(fakeRepo({ deleted: true, members: { s: 'student' } }));
    await expect(gone.courses.leaveCourse('s', C)).rejects.toMatchObject({ type: 'not-found' });
  });

  it('remove student: membership, attempts → expired in one transaction, then room', async () => {
    const repo = fakeRepo({ members: { o: 'owner', s: 'student' } });
    const { courses, order, audit } = services(repo);
    await courses.removeMember('o', C, 's');
    expect(repo.m.has('s')).toBe(false);
    expect(order).toEqual(['BEGIN', 'expire:s', 'COMMIT', 'removeUser:s']);
    expect(audit).toEqual([
      {
        actorId: 'o',
        action: 'delete',
        entity: 'member',
        entityId: 's',
        meta: { courseId: C, role: 'student' },
      },
    ]);
  });

  it('co_instructor leaves with the same consequences; audit action leave', async () => {
    const repo = fakeRepo({ members: { o: 'owner', ci: 'co_instructor' } });
    const { courses, order, audit } = services(repo);
    await courses.leaveCourse('ci', C);
    expect(repo.m.has('ci')).toBe(false);
    expect(order).toContain('expire:ci');
    expect(audit[0]).toMatchObject({ action: 'leave', entityId: 'ci' });
  });
});

describe('ownership transfer (SRS-FUN-65)', () => {
  const members = { o: 'owner', ci: 'co_instructor', s: 'student' };

  it('co_instructor becomes owner, previous owner — co_instructor; exactly one owner', async () => {
    const repo = fakeRepo({ members });
    const { courses, audit } = services(repo);
    await courses.transferOwnership('o', C, { newOwnerId: 'ci', password: 'p' });
    expect(Object.fromEntries(repo.m)).toEqual({ o: 'co_instructor', ci: 'owner', s: 'student' });
    expect([...repo.m.values()].filter((r) => r === 'owner')).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'transfer_ownership',
      entity: 'course',
      meta: { fromUserId: 'o', toUserId: 'ci' },
    });
  });

  it.each([['s'], ['nobody'], ['o']])('target %s (not co_instructor) → 422', async (target) => {
    const repo = fakeRepo({ members });
    await expect(
      services(repo).courses.transferOwnership('o', C, { newOwnerId: target, password: 'p' }),
    ).rejects.toMatchObject({ type: 'transfer-target-invalid' });
    expect(repo.m.get('o')).toBe('owner');
  });

  it('wrong password → 403 before any change', async () => {
    const repo = fakeRepo({ members });
    const { courses, order } = services(repo, {
      reauthenticate: async () => {
        throw new DomainError('reauthentication-failed');
      },
    });
    await expect(
      courses.transferOwnership('o', C, { newOwnerId: 'ci', password: 'x' }),
    ).rejects.toMatchObject({ type: 'reauthentication-failed' });
    expect(order).toEqual([]);
  });

  it('owner role lost by a concurrent request → 403', async () => {
    const repo = fakeRepo({ members: { o: 'co_instructor', ci: 'co_instructor' } });
    await expect(
      services(repo).courses.transferOwnership('o', C, { newOwnerId: 'ci', password: 'p' }),
    ).rejects.toMatchObject({ type: 'forbidden' });
  });

  it('co_instructor cannot remove the owner role through removeMember (409)', async () => {
    const repo = fakeRepo({ members });
    await expect(services(repo).courses.removeMember('ci', C, 'o')).rejects.toMatchObject({
      type: 'owner-cannot-be-removed',
    });
  });
});

describe('course deletion (SRS-FUN-66)', () => {
  it('deleted_at, codes revoked, attempts expired in one transaction; room closed after COMMIT', async () => {
    const repo = fakeRepo({ members: { o: 'owner' } });
    const { courses, order, audit } = services(repo);
    await courses.deleteCourse('o', C);
    expect(repo.calls).toEqual(['softDelete', 'revokeAllInviteCodes']);
    expect(order).toEqual(['BEGIN', 'expire:*', 'COMMIT', `closeCourse:${C}`]);
    expect(audit[0]).toMatchObject({ action: 'delete', entity: 'course', entityId: C });
  });

  it('already deleted → 404, nothing changes', async () => {
    const repo = fakeRepo({ deleted: true });
    await expect(services(repo).courses.deleteCourse('o', C)).rejects.toMatchObject({
      type: 'not-found',
    });
    expect(repo.calls).toEqual([]);
  });
});

describe('joining by invite code (SRS-FUN-05)', () => {
  const code = (/** @type {object} */ over = {}) => ({
    id: 'ic',
    course_id: C,
    course_title: 'Бази даних',
    code: 'ABCD2345',
    role: 'student',
    expires_at: new Date(Date.now() + DAY),
    revoked_at: null,
    used_at: null,
    created_at: NOW,
    ...over,
  });

  it.each([
    ['unknown', []],
    ['revoked', [code({ revoked_at: NOW })]],
    ['expired', [code({ expires_at: new Date(Date.now() - 1) })]],
    ['used co_instructor', [code({ role: 'co_instructor', used_at: NOW })]],
  ])('%s code → 422 invite-code-invalid', async (_name, codes) => {
    const repo = fakeRepo({ codes });
    await expect(services(repo).invitations.joinCourse('u', 'ABCD2345')).rejects.toMatchObject({
      type: 'invite-code-invalid',
    });
    expect(repo.m.has('u')).toBe(false);
  });

  it('student code is reusable and is not marked used', async () => {
    const repo = fakeRepo({ members: { o: 'owner' }, codes: [code()] });
    const { invitations, audit } = services(repo);
    expect(await invitations.joinCourse('u1', 'ABCD2345')).toEqual({
      courseId: C,
      courseTitle: 'Бази даних',
      role: 'student',
      joinedAt: NOW.toISOString(),
    });
    await invitations.joinCourse('u2', 'ABCD2345');
    expect(repo.calls).toEqual([]);
    expect(audit.map((a) => [a.action, a.entity, a.entityId])).toEqual([
      ['create', 'member', 'u1'],
      ['create', 'member', 'u2'],
    ]);
  });

  it('co_instructor code is marked used on the first join', async () => {
    const repo = fakeRepo({ codes: [code({ role: 'co_instructor' })] });
    await services(repo).invitations.joinCourse('u', 'ABCD2345');
    expect(repo.m.get('u')).toBe('co_instructor');
    expect(repo.calls).toEqual(['markUsed:ic']);
  });

  it('already a member → 409; one-time code is not spent', async () => {
    const repo = fakeRepo({ members: { u: 'student' }, codes: [code({ role: 'co_instructor' })] });
    await expect(services(repo).invitations.joinCourse('u', 'ABCD2345')).rejects.toMatchObject({
      type: 'already-member',
    });
    expect(repo.m.get('u')).toBe('student');
    expect(repo.calls).toEqual([]);
  });
});

describe('invite code creation (SRS-FUN-04)', () => {
  it('collision with an existing code → new code; co_instructor expires in 2 days', async () => {
    vi.useFakeTimers({ now: NOW });
    const repo = fakeRepo();
    repo.insertInviteCode
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async (/** @type {any} */ c) => ({
        id: 'ic',
        course_id: c.courseId,
        code: c.code,
        role: c.role,
        expires_at: c.expiresAt,
        revoked_at: null,
        used_at: null,
        created_at: c.createdAt,
      }));
    const created = await services(repo).invitations.createInviteCode('o', C, {
      role: 'co_instructor',
    });
    expect(repo.insertInviteCode).toHaveBeenCalledTimes(2);
    const [first, second] = repo.insertInviteCode.mock.calls.map(
      (/** @type {any[]} */ a) => a[0].code,
    );
    expect(first).not.toBe(second);
    expect(created).toMatchObject({
      role: 'co_instructor',
      expiresAt: new Date(NOW.getTime() + 2 * DAY).toISOString(),
      usedAt: null,
      revokedAt: null,
    });
  });

  it('revoke of a code from another course → 404', async () => {
    await expect(
      services(fakeRepo()).invitations.revokeInviteCode('o', C, 'foreign'),
    ).rejects.toMatchObject({ type: 'not-found' });
  });
});
