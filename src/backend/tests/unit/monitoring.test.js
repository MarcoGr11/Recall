// Зріз 7, unit: побудова рядків теплової карти (SRS-FUN-46, SRS-FUN-58, SRS-FUN-76), фільтри
// ролей і стану курсу для підтвердження засвоєння (SRS-FUN-47, SRS-FUN-68), експорт CSV
// (SRS-FUN-74).
import { describe, expect, it, vi } from 'vitest';
import { createTestCore } from '../helpers/core.js';

const T1 = 't1';
const T2 = 't2';
const AT = new Date('2026-12-10T08:00:00Z');
const topic = (
  /** @type {string} */ id,
  /** @type {number} */ position,
  /** @type {Date | null} */ archived = null,
) => ({
  id,
  title: `Тема ${id}`,
  position,
  archived_at: archived,
});
const cell = (o) => ({
  user_id: 'u1',
  display_name: 'Олена',
  email: 'o@chnu.edu.ua',
  last_activity_at: AT,
  topic_id: T1,
  answered: 0,
  recent: [],
  confirmed: false,
  ...o,
});

/** @param {{ rows?: any[], total?: number, role?: string | null, topics?: any[], events?: object,
 *   inserted?: any, deleted?: boolean }} o */
function service(o = {}) {
  const audit = vi.fn(async () => {});
  const core = createTestCore({
    transactionManager: { run: async (fn) => fn() },
    auditLogRepository: { record: audit },
    courseRepository: {
      findForUser: async () => ({ event_count: 0, last_event_date: null, ...o.events }),
      listTopics: async () => o.topics ?? [topic(T1, 1), topic(T2, 2, AT)],
      memberRole: async () => ('role' in o ? o.role : 'student'),
      findTopics: async () => (o.topics ?? [topic(T1, 1)]).slice(0, 1),
    },
    attemptRepository: {
      heatmap: async () => ({ total: o.total ?? 1, rows: o.rows ?? [] }),
      insertConfirmation: async () => o.inserted,
      findConfirmation: async () => ({
        user_id: 'u1',
        topic_id: T1,
        confirmed_by: 'old',
        confirmed_at: AT,
      }),
      deleteConfirmation: async () => o.deleted ?? true,
    },
  });
  return { mastery: core.monitoring.masteryService, audit };
}

describe('MasteryService.heatmap', () => {
  it('groups student × topic rows; mastery from the last 10 answers; NULL without answers', async () => {
    const { mastery } = service({
      rows: [
        cell({
          topic_id: T1,
          answered: 12,
          recent: [true, true, false, true, true, true, true, true, false, true],
          confirmed: true,
        }),
        cell({ topic_id: T2 }),
        cell({
          user_id: 'u2',
          display_name: 'Петро',
          email: 'p@chnu.edu.ua',
          last_activity_at: null,
          topic_id: T1,
        }),
        cell({
          user_id: 'u2',
          display_name: 'Петро',
          email: 'p@chnu.edu.ua',
          last_activity_at: null,
          topic_id: T2,
        }),
      ],
      total: 2,
    });
    const map = await mastery.heatmap('owner', 'c', { page: 1, limit: 20 });
    expect(map.items).toEqual([
      {
        userId: 'u1',
        displayName: 'Олена',
        email: 'o@chnu.edu.ua',
        lastActivityAt: AT.toISOString(),
        cells: [
          { topicId: T1, mastery: 0.8, answered: 12, confirmed: true },
          { topicId: T2, mastery: null, answered: 0, confirmed: false },
        ],
      },
      expect.objectContaining({ userId: 'u2', lastActivityAt: null }),
    ]);
    expect(map).toMatchObject({ completed: false, page: 1, limit: 20, total: 2 });
  });

  it('archived topics stay in the map with archivedAt so the client can mark them', async () => {
    const { mastery } = service();
    const map = await mastery.heatmap('owner', 'c', { page: 1, limit: 20 });
    expect(map.topics.map((t) => t.archivedAt)).toEqual([null, AT.toISOString()]);
  });

  it('course without topics → rows without cells; completed course → completed: true', async () => {
    const { mastery } = service({
      rows: [cell({ topic_id: null })],
      topics: [],
      events: { event_count: 1, last_event_date: '2026-01-01' },
    });
    const map = await mastery.heatmap('owner', 'c', { page: 1, limit: 20 });
    expect(map.items[0].cells).toEqual([]);
    expect(map.completed).toBe(true);
  });
});

describe('MasteryService.confirm / revoke (filters)', () => {
  it.each(['owner', 'co_instructor', null])('target with role %s → 404', async (role) => {
    await expect(service({ role }).mastery.confirm('a', 'c', 'u1', T1)).rejects.toMatchObject({
      type: 'not-found',
    });
  });

  it('topic of another course → 404; completed course → 409 course-completed', async () => {
    await expect(
      service({ topics: [] }).mastery.confirm('a', 'c', 'u1', 'x'),
    ).rejects.toMatchObject({ type: 'not-found' });
    const done = service({ events: { event_count: 2, last_event_date: '2026-01-01' } });
    await expect(done.mastery.confirm('a', 'c', 'u1', T1)).rejects.toMatchObject({
      type: 'course-completed',
    });
    await expect(done.mastery.revoke('a', 'c', 'u1', T1)).rejects.toMatchObject({
      type: 'course-completed',
    });
  });

  it('new confirmation → created and audit confirm; repeated → existing record without audit', async () => {
    const fresh = service({
      inserted: { user_id: 'u1', topic_id: T1, confirmed_by: 'a', confirmed_at: AT },
    });
    expect(await fresh.mastery.confirm('a', 'c', 'u1', T1)).toEqual({
      created: true,
      confirmation: { userId: 'u1', topicId: T1, confirmedBy: 'a', confirmedAt: AT.toISOString() },
    });
    expect(fresh.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'confirm', entity: 'mastery', entityId: 'u1' }),
    );
    const again = service({ inserted: undefined });
    expect(await again.mastery.confirm('a', 'c', 'u1', T1)).toMatchObject({
      created: false,
      confirmation: { confirmedBy: 'old' },
    });
    expect(again.audit).not.toHaveBeenCalled();
  });

  it('revoke: missing confirmation → 404; otherwise audit revoke', async () => {
    await expect(
      service({ deleted: false }).mastery.revoke('a', 'c', 'u1', T1),
    ).rejects.toMatchObject({ type: 'not-found' });
    const ok = service();
    await ok.mastery.revoke('a', 'c', 'u1', T1);
    expect(ok.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'revoke', entity: 'mastery' }),
    );
  });
});

describe('MasteryService.exportHeatmap (CSV)', () => {
  it('BOM, non-archived topics, empty mastery, escaping and CSV injection guard', async () => {
    const { mastery } = service({
      rows: [
        cell({ display_name: '=HYPERLINK("x")', topic_id: T1, recent: [true, false], answered: 2 }),
        cell({ display_name: '=HYPERLINK("x")', topic_id: T2, recent: [true], answered: 1 }),
        cell({
          user_id: 'u2',
          display_name: 'Коваль, Олена',
          last_activity_at: null,
          topic_id: T1,
        }),
        cell({
          user_id: 'u2',
          display_name: 'Коваль, Олена',
          last_activity_at: null,
          topic_id: T2,
        }),
      ],
      total: 2,
    });
    const csv = await mastery.exportHeatmap('owner', 'c');
    expect(csv.split('\r\n')).toEqual([
      '﻿displayName,email,lastActivityAt,Тема t1',
      `"'=HYPERLINK(""x"")",o@chnu.edu.ua,${AT.toISOString()},0.5`,
      '"Коваль, Олена",o@chnu.edu.ua,,',
      '',
    ]);
  });
});
