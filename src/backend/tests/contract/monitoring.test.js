// Зріз 7 «Моніторинг групи і теплова карта» ↔ docs/api/openapi.yaml: кожна операція тегу
// Monitoring, крім результатів пробного тесту (tests/contract/mockTests.test.js), — успіх і кожен оголошений код помилки
// (набір перевірок — tests/helpers/slice.js). Логіку на реальних PostgreSQL і Redis перевіряє
// tests/integration/monitoring.test.js, канал Socket.io — tests/integration/socket.test.js.
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { COURSE_ID, signToken } from '../helpers/app.js';
import { assertMatchesContract } from '../helpers/contract.js';
import { operations } from '../helpers/openapi.js';
import { contractSlice } from '../helpers/slice.js';

const STUDENT_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a95';
const TOPIC_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a94';
const ATTEMPT_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a99';
const AT = '2026-12-11T09:15:00.000Z';
const C = `/courses/${COURSE_ID}`;
const CONFIRMATION = {
  userId: STUDENT_ID,
  topicId: TOPIC_ID,
  confirmedBy: STUDENT_ID,
  confirmedAt: AT,
};

/** @type {import('../helpers/slice.js').Slice} */
const SLICE = {
  getHeatmap: {
    method: 'get',
    path: `${C}/heatmap`,
    query: '?page=1&limit=20',
    service: 'masteryService',
    fn: 'heatmap',
    result: {
      completed: false,
      topics: [
        { id: TOPIC_ID, title: 'Нормалізація', position: 1, archivedAt: null },
        { id: ATTEMPT_ID, title: 'Архівна', position: 2, archivedAt: AT },
      ],
      items: [
        {
          userId: STUDENT_ID,
          displayName: 'Олена Коваль',
          email: 'o.koval@chnu.edu.ua',
          lastActivityAt: AT,
          cells: [
            { topicId: TOPIC_ID, mastery: 0.8, answered: 12, confirmed: true },
            { topicId: ATTEMPT_ID, mastery: null, answered: 0, confirmed: false },
          ],
        },
      ],
      page: 1,
      limit: 20,
      total: 1,
    },
    guard: true,
    errors: { 404: ['not-found'] },
  },
  exportHeatmap: {
    method: 'get',
    path: `${C}/heatmap-export`,
    service: 'masteryService',
    fn: 'exportHeatmap',
    result:
      '﻿displayName,email,lastActivityAt,Нормалізація\r\nОлена Коваль,o.koval@chnu.edu.ua,2026-12-11T09:15:00.000Z,0.8\r\n',
    guard: true,
    errors: { 404: ['not-found'] },
  },
  listLiveAttempts: {
    method: 'get',
    path: `${C}/live-attempts`,
    service: 'antiCheatEventService',
    fn: 'listLive',
    result: {
      items: [
        {
          attemptId: ATTEMPT_ID,
          userId: STUDENT_ID,
          displayName: 'Олена Коваль',
          email: 'o.koval@chnu.edu.ua',
          mode: 'practice',
          startedAt: AT,
          deadlineAt: '2026-12-11T09:35:00.000Z',
          answered: 4,
          correct: 3,
          exitCount: 1,
          awayMs: 12000,
          eventLimitReached: false,
        },
      ],
    },
    guard: true,
    errors: { 404: ['not-found'] },
  },
  confirmMastery: {
    method: 'put',
    path: `${C}/members/${STUDENT_ID}/mastery-confirmations/${TOPIC_ID}`,
    service: 'masteryService',
    fn: 'confirm',
    result: { created: false, confirmation: CONFIRMATION },
    guard: true,
    reserved: [201], // 201 — окремий тест нижче (новий запис)
    errors: { 404: ['not-found'], 409: ['course-completed'] },
  },
  revokeMastery: {
    method: 'delete',
    path: `${C}/members/${STUDENT_ID}/mastery-confirmations/${TOPIC_ID}`,
    service: 'masteryService',
    fn: 'revoke',
    guard: true,
    errors: { 404: ['not-found'], 409: ['course-completed'] },
  },
};

const { send, appWith, describeOperations } = contractSlice(SLICE);

it('slice covers Monitoring operations except mock-test results (mockTests.test.js)', () => {
  const monitoring = operations()
    .filter((o) => o.op.tags?.includes('Monitoring'))
    .map((o) => o.operationId);
  expect(monitoring.filter((id) => !(id in SLICE))).toEqual(['getMockTestResults']);
});

describeOperations();

describe('Monitoring: HTTP specifics', () => {
  const op = (/** @type {string} */ id) =>
    /** @type {any} */ (operations().find((o) => o.operationId === id));

  it('confirmMastery: new confirmation → 201, the actor, student and topic reach the service', async () => {
    /** @type {any[]} */ let args = [];
    const app = await appWith(
      'confirmMastery',
      async (/** @type {any[]} */ ...a) => (
        (args = a),
        { created: true, confirmation: CONFIRMATION }
      ),
    );
    const res = await send(app, 'confirmMastery');
    expect(res.status).toBe(201);
    assertMatchesContract(op('confirmMastery'), res);
    expect(args.slice(1)).toEqual([COURSE_ID, STUDENT_ID, TOPIC_ID]);
  });

  it('exportHeatmap: attachment heatmap.csv in UTF-8', async () => {
    const app = await appWith('exportHeatmap', async () => SLICE.exportHeatmap.result);
    const res = await request(app)
      .get(`/api/v1${C}/heatmap-export`)
      .set('Authorization', `Bearer ${signToken()}`);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="heatmap.csv"');
    expect(res.text.startsWith('﻿')).toBe(true);
  });

  it('getHeatmap: limit over 100 → 400', async () => {
    const app = await appWith('getHeatmap', async () => SLICE.getHeatmap.result);
    const res = await request(app)
      .get(`/api/v1${C}/heatmap?limit=101`)
      .set('Authorization', `Bearer ${signToken()}`);
    expect(res.status).toBe(400);
  });
});
