// Зріз 3 «Теми, контрольні заходи і питання вручну» ↔ docs/api/openapi.yaml (набір перевірок —
// tests/helpers/slice.js) і особливості HTTP-шару зрізу: схеми QuestionCreate і QuestionUpdate
// з правилом правильних варіантів (§2.7.1), ролі x-roles, параметри query. Бізнес-логіку на
// реальній БД перевіряє tests/integration/content.test.js. Лекційні матеріали — зріз 6
// (tests/contract/generation.test.js), зразки тестів — зріз 8 (tests/contract/mockTests.test.js).
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { COURSE_ID, createTestApp, signToken, USER_ID } from '../helpers/app.js';
import { operations } from '../helpers/openapi.js';
import { contractSlice } from '../helpers/slice.js';

const TOPIC_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a94';
const EVENT_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a95';
const QUESTION_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a96';
const AT = '2026-12-08T09:15:00.000Z';
const TOPIC = { id: TOPIC_ID, title: 'Нормалізація', position: 1, archivedAt: null };
const EVENT = {
  id: EVENT_ID,
  type: 'module',
  title: 'Модульна контрольна 1',
  eventDate: '2026-12-20',
  topicIds: [TOPIC_ID],
};
const OPTIONS = [
  { text: 'Немає транзитивних залежностей неключових атрибутів', isCorrect: true },
  { text: 'Немає повторюваних груп', isCorrect: false },
];
const QUESTION = {
  id: QUESTION_ID,
  topicId: TOPIC_ID,
  type: 'single',
  status: 'approved',
  source: 'manual',
  stem: 'Що вимагає `3НФ`?',
  explanation: null,
  options: OPTIONS.map((o, i) => ({
    ...o,
    id: `${QUESTION_ID.slice(0, -1)}${i}`,
    position: i + 1,
  })),
  version: 1,
  generationJobId: null,
  rejectReason: null,
  replacesQuestionId: null,
  duplicateOfId: null,
  createdAt: AT,
};
const page = (/** @type {unknown[]} */ items) => ({
  items,
  page: 1,
  limit: 20,
  total: items.length,
});
const C = `/courses/${COURSE_ID}`;

/** @type {import('../helpers/slice.js').Slice} */
const SLICE = {
  listTopics: {
    method: 'get',
    path: `${C}/topics`,
    query: '?includeArchived=true',
    service: 'courseService',
    fn: 'listTopics',
    result: { items: [TOPIC, { ...TOPIC, position: 2, archivedAt: AT }] },
    guard: true,
    errors: { 404: ['not-found'] },
  },
  createTopic: {
    method: 'post',
    path: `${C}/topics`,
    body: { title: 'Індекси', position: 1 },
    service: 'courseService',
    fn: 'createTopic',
    result: TOPIC,
    guard: true,
    // 400 — понад 500 тем курсу; 409 оголошено без умови в документації (рішення 08.12.2026).
    errors: { 400: ['validation-error'], 404: ['not-found'] },
    reserved: [409],
  },
  updateTopic: {
    method: 'patch',
    path: `${C}/topics/${TOPIC_ID}`,
    body: { position: 2, archived: true },
    service: 'courseService',
    fn: 'updateTopic',
    result: { ...TOPIC, position: 2, archivedAt: AT },
    guard: true,
    errors: { 404: ['not-found'] },
    reserved: [409],
  },
  listControlEvents: {
    method: 'get',
    path: `${C}/control-events`,
    query: '?page=1&limit=20',
    service: 'courseService',
    fn: 'listControlEvents',
    result: page([EVENT]),
    guard: true,
    errors: { 404: ['not-found'] },
  },
  createControlEvent: {
    method: 'post',
    path: `${C}/control-events`,
    body: {
      type: 'module',
      title: 'Модульна контрольна 1',
      eventDate: '2026-12-20',
      topicIds: [TOPIC_ID],
    },
    service: 'courseService',
    fn: 'createControlEvent',
    result: EVENT,
    guard: true,
    errors: { 404: ['not-found'], 422: ['invalid-reference'] },
  },
  updateControlEvent: {
    method: 'patch',
    path: `${C}/control-events/${EVENT_ID}`,
    body: { eventDate: '2026-12-22', topicIds: [TOPIC_ID] },
    service: 'courseService',
    fn: 'updateControlEvent',
    result: { ...EVENT, eventDate: '2026-12-22' },
    guard: true,
    errors: { 404: ['not-found'], 422: ['invalid-reference'] },
  },
  deleteControlEvent: {
    method: 'delete',
    path: `${C}/control-events/${EVENT_ID}`,
    service: 'courseService',
    fn: 'deleteControlEvent',
    guard: true,
    errors: { 404: ['not-found'], 409: ['has-dependencies'] },
  },
  listQuestions: {
    method: 'get',
    path: `${C}/questions`,
    query: `?status=approved&topicId=${TOPIC_ID}`,
    service: 'moderationService',
    fn: 'listQuestions',
    result: page([{ ...QUESTION, duplicateOfId: undefined }]),
    guard: true,
    errors: { 404: ['not-found'] },
  },
  createQuestion: {
    method: 'post',
    path: `${C}/questions`,
    body: { topicId: TOPIC_ID, type: 'single', stem: QUESTION.stem, options: OPTIONS },
    service: 'moderationService',
    fn: 'createQuestion',
    result: QUESTION,
    guard: true,
    errors: { 404: ['not-found'], 422: ['invalid-reference'] },
  },
  updateQuestion: {
    method: 'patch',
    path: `${C}/questions/${QUESTION_ID}`,
    body: { version: 1, stem: 'Що вимагає третя нормальна форма?' },
    service: 'moderationService',
    fn: 'updateQuestion',
    result: { ...QUESTION, version: 2 },
    guard: true,
    errors: {
      // 400 — варіанти чернетки не відповідають типу після зміни лише одного з полів.
      400: ['validation-error'],
      404: ['not-found'],
      409: ['version-conflict'],
      422: ['question-not-editable', 'invalid-reference'],
    },
  },
  retireQuestion: {
    method: 'post',
    path: `${C}/questions/${QUESTION_ID}/retirement`,
    body: { version: 1, voidAnswers: true },
    service: 'moderationService',
    fn: 'retireQuestion',
    guard: true,
    errors: { 404: ['not-found'], 409: ['version-conflict'], 422: ['question-not-editable'] },
  },
};

const { send, describeOperations } = contractSlice(SLICE);

it('slice covers Content operations except lecture materials (slice 6) and source tests (slice 8)', () => {
  const content = operations()
    .filter((o) => o.op.tags?.includes('Content'))
    .map((o) => o.operationId);
  expect(content.filter((id) => !(id in SLICE)).sort()).toEqual([
    'deleteLectureMaterial',
    'listLectureMaterials',
    'listSourceTests',
    'uploadLectureMaterial',
    'uploadSourceTest',
  ]);
});

describeOperations();

/** Застосунок з підробкою, що записує аргументи виклику. */
async function recording(/** @type {string} */ id, /** @type {object} */ options = {}) {
  /** @type {any[][]} */ const args = [];
  const spec = SLICE[id];
  const app = await createTestApp({
    [spec.service]: { [spec.fn]: async (/** @type {any[]} */ ...a) => (args.push(a), spec.result) },
    ...options,
  });
  return { app, args };
}

describe('HTTP layer of the slice', () => {
  it.each([
    ['single with two correct options', 'single', [true, true]],
    ['single without a correct option', 'single', [false, false]],
    ['multi without a correct option', 'multi', [false, false, false]],
  ])('createQuestion: %s → 400 with pointer /options', async (_why, type, flags) => {
    const { app, args } = await recording('createQuestion');
    const options = flags.map((isCorrect, i) => ({ text: `Варіант ${i + 1}`, isCorrect }));
    const res = await send(app, 'createQuestion', {
      body: { ...SLICE.createQuestion.body, type, options },
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([expect.objectContaining({ pointer: '/options' })]);
    expect(args).toEqual([]);
  });

  it('createQuestion: 1 or 9 options, stem over 2000 characters → 400', async () => {
    const { app } = await recording('createQuestion');
    const body = SLICE.createQuestion.body;
    const nine = Array.from({ length: 9 }, (_, i) => ({ text: `В${i}`, isCorrect: i === 0 }));
    for (const patch of [
      { options: [OPTIONS[0]] },
      { options: nine },
      { stem: 'x'.repeat(2001) },
      { options: [{ text: 'x'.repeat(501), isCorrect: true }, OPTIONS[1]] },
    ])
      expect((await send(app, 'createQuestion', { body: { ...body, ...patch } })).status).toBe(400);
  });

  it('createQuestion: author and body with Markdown code reach the service as is', async () => {
    const { app, args } = await recording('createQuestion');
    const stem = 'Що виведе код?\n```js\nconsole.log(typeof null);\n```';
    const body = { ...SLICE.createQuestion.body, stem, explanation: 'Див. `typeof`.' };
    expect((await send(app, 'createQuestion', { body })).status).toBe(201);
    expect(args).toEqual([[USER_ID, COURSE_ID, body]]);
  });

  it('updateQuestion: only version → 400; options with a mismatching type → 400', async () => {
    const { app, args } = await recording('updateQuestion');
    expect((await send(app, 'updateQuestion', { body: { version: 1 } })).status).toBe(400);
    const res = await send(app, 'updateQuestion', {
      body: {
        version: 1,
        type: 'single',
        options: OPTIONS.map((o) => ({ ...o, isCorrect: true })),
      },
    });
    expect(res.status).toBe(400);
    expect(args).toEqual([]);
  });

  it('retireQuestion: voidAnswers defaults to false', async () => {
    const { app, args } = await recording('retireQuestion');
    expect((await send(app, 'retireQuestion', { body: { version: 4 } })).status).toBe(204);
    expect(args[0][3]).toEqual({ version: 4, voidAnswers: false });
  });

  it('listQuestions: drafts by default; listTopics: active topics by default', async () => {
    const questions = await recording('listQuestions');
    const auth = { Authorization: `Bearer ${signToken()}` };
    await request(questions.app).get(`/api/v1${C}/questions`).set(auth);
    expect(questions.args[0].slice(1)).toEqual([{ status: 'draft' }, { page: 1, limit: 20 }]);
    const topics = await recording('listTopics');
    await request(topics.app).get(`/api/v1${C}/topics`).set(auth);
    await request(topics.app).get(`/api/v1${C}/topics?includeArchived=true`).set(auth);
    expect(topics.args.map((a) => a[1])).toEqual([false, true]);
    const bad = await request(topics.app).get(`/api/v1${C}/topics?includeArchived=maybe`).set(auth);
    expect(bad.status).toBe(400);
  });

  it('control event: repeated topic, unknown type, invalid date or empty topics → 400', async () => {
    const { app } = await recording('createControlEvent');
    const body = SLICE.createControlEvent.body;
    for (const patch of [
      { topicIds: [TOPIC_ID, TOPIC_ID] },
      { topicIds: [] },
      { type: 'quiz' },
      { eventDate: '2026-13-01' },
      { title: '' },
    ])
      expect((await send(app, 'createControlEvent', { body: { ...body, ...patch } })).status).toBe(
        400,
      );
  });

  it('PATCH with an empty body → 400 (minProperties 1)', async () => {
    for (const id of ['updateTopic', 'updateControlEvent']) {
      const { app } = await recording(id);
      expect((await send(app, id, { body: {} })).status, id).toBe(400);
    }
  });

  it('student reads topics and control events of the course; content changes → 403', async () => {
    const auth = { Authorization: `Bearer ${signToken()}` };
    for (const id of ['listTopics', 'listControlEvents']) {
      const { app } = await recording(id, { role: 'student' });
      expect((await send(app, id)).status, id).toBe(200);
    }
    const app = await createTestApp({ role: 'student' });
    for (const id of Object.keys(SLICE).filter(
      (k) => !k.startsWith('listT') && !k.startsWith('listC'),
    )) {
      const { method, path, body } = SLICE[id];
      const req = request(app)[method](`/api/v1${path}`).set(auth);
      expect((await (body ? req.send(body) : req)).status, id).toBe(403);
    }
  });
});
