// Зріз 8 «Пробний тест і антисписування» ↔ docs/api/openapi.yaml: зразки тестів, пробні тести,
// результати групи — успіх і кожен оголошений код помилки (tests/helpers/slice.js), multipart
// зразка зі структурою (частина application/json), старт спроби mock_test (422
// mock-test-closed), постановка mock_questions. Логіку на реальних PostgreSQL і Redis перевіряє
// tests/integration/mockTests.test.js.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../../src/core/errors/index.js';
import { COURSE_ID, createTestApp, signToken } from '../helpers/app.js';
import { assertMatchesContract } from '../helpers/contract.js';
import { operations } from '../helpers/openapi.js';
import { makePdf } from '../helpers/pdf.js';
import { contractSlice, throwing } from '../helpers/slice.js';

const EVENT_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a93';
const TOPIC_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a94';
const SOURCE_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a95';
const MOCK_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a96';
const STUDENT_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a97';
const ATTEMPT_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a99';
const AT = '2026-12-11T09:15:00.000Z';
const C = `/courses/${COURSE_ID}`;
const M = `${C}/control-events/${EVENT_ID}/mock-test`;
const page = (/** @type {object[]} */ items) => ({
  items,
  page: 1,
  limit: 20,
  total: items.length,
});

const STRUCTURE = [{ topicId: TOPIC_ID, questionType: 'single', questionCount: 10 }];
const SOURCE_TEST = {
  id: SOURCE_ID,
  controlEventId: EVENT_ID,
  timeLimitMinutes: 40,
  pageCount: 3,
  structure: STRUCTURE,
  uploadedAt: AT,
};
const MOCK_TEST = {
  id: MOCK_ID,
  controlEventId: EVENT_ID,
  controlEventType: 'module',
  controlEventTitle: 'Модульна контрольна 1',
  eventDate: '2026-12-20',
  timeLimitMinutes: 40,
  questionCount: 10,
  publishedAt: AT,
};

/** @type {import('../helpers/slice.js').Slice} */
const SLICE = {
  listSourceTests: {
    method: 'get',
    path: `${C}/source-tests`,
    query: '?page=1&limit=20',
    service: 'courseService',
    fn: 'listSourceTests',
    result: page([SOURCE_TEST]),
    guard: true,
    errors: { 404: ['not-found'] },
  },
  listMockTests: {
    method: 'get',
    path: `${C}/mock-tests`,
    query: '?page=1&limit=20',
    service: 'mockTestService',
    fn: 'list',
    result: page([MOCK_TEST]),
    guard: true,
    errors: { 404: ['not-found'] },
  },
  publishMockTest: {
    method: 'put',
    path: M,
    body: { sourceTestId: SOURCE_ID },
    service: 'mockTestService',
    fn: 'publish',
    result: { created: false, mockTest: MOCK_TEST },
    guard: true,
    reserved: [201], // 201 — окремий тест нижче (перша публікація)
    errors: { 404: ['not-found'], 422: ['insufficient-question-pool'] },
  },
  deleteMockTest: {
    method: 'delete',
    path: M,
    service: 'mockTestService',
    fn: 'delete',
    guard: true,
    errors: { 404: ['not-found'], 409: ['has-dependencies'] },
  },
  getMockTestResults: {
    method: 'get',
    path: `${M}/results`,
    query: '?page=1&limit=20',
    service: 'mockTestService',
    fn: 'results',
    result: page([
      {
        userId: STUDENT_ID,
        displayName: 'Олена Коваль',
        email: 'o.koval@chnu.edu.ua',
        attempts: 2,
        bestScore: 0.9,
        lastScore: 0.8,
        lastExitCount: 1,
        topics: [{ topicId: TOPIC_ID, score: 0.8 }],
      },
      {
        userId: ATTEMPT_ID,
        displayName: 'Петро Шевчук',
        email: 'p.shevchuk@chnu.edu.ua',
        attempts: 0,
        bestScore: null,
        lastScore: null,
        lastExitCount: null,
        topics: [],
      },
    ]),
    guard: true,
    errors: { 404: ['not-found'] },
  },
};

const { send, appWith, describeOperations } = contractSlice(SLICE);
const op = (/** @type {string} */ id) =>
  /** @type {any} */ (operations().find((o) => o.operationId === id));

it('slice covers every Mock tests operation and source tests', () => {
  const ids = operations()
    .filter((o) => o.op.tags?.includes('Mock tests'))
    .map((o) => o.operationId);
  expect(ids.length).toBeGreaterThan(0);
  expect(ids.filter((id) => !(id in SLICE) && id !== 'uploadSourceTest')).toEqual([]);
});

describeOperations();

describe('Mock tests: HTTP specifics', () => {
  it('publishMockTest: first publication → 201; the actor, course, event and body reach the service', async () => {
    /** @type {any[]} */ let args = [];
    const app = await appWith(
      'publishMockTest',
      async (/** @type {any[]} */ ...a) => ((args = a), { created: true, mockTest: MOCK_TEST }),
    );
    const res = await send(app, 'publishMockTest');
    expect(res.status).toBe(201);
    assertMatchesContract(op('publishMockTest'), res);
    expect(args.slice(1)).toEqual([COURSE_ID, EVENT_ID, { sourceTestId: SOURCE_ID }]);
  });

  it('listMockTests is open to students of the course', async () => {
    const app = await createTestApp({
      role: 'student',
      mockTestService: { list: async () => SLICE.listMockTests.result },
    });
    expect((await send(app, 'listMockTests')).status).toBe(200);
  });

  it.each(['listSourceTests', 'publishMockTest', 'getMockTestResults', 'deleteMockTest'])(
    '%s: student → 403',
    async (id) => {
      const app = await createTestApp({
        role: 'student',
        [SLICE[id].service]: { [SLICE[id].fn]: async () => SLICE[id].result },
      });
      expect((await send(app, id)).status).toBe(403);
    },
  );
});

describe('uploadSourceTest (multipart зі структурою, SRS-FUN-10, SRS-FUN-34)', () => {
  const declared = Object.keys(op('uploadSourceTest').op.responses).map(Number);
  const url = `/api/v1${C}/control-events/${EVENT_ID}/source-tests`;
  const pdf = makePdf(['Sample test']);
  /** @type {Set<number>} */
  const covered = new Set();
  const check = (/** @type {import('supertest').Response} */ res, /** @type {number} */ status) => {
    expect(res.status, res.text).toBe(status);
    assertMatchesContract(op('uploadSourceTest'), res);
    covered.add(status);
  };
  /** @param {() => Promise<unknown>} impl @param {object} [options] */
  const app = (impl, options = {}) =>
    createTestApp({ courseService: { uploadSourceTest: impl }, ...options });
  /**
   * @param {import('express').Express} a
   * @param {{ file?: Buffer, type?: string, token?: boolean, structure?: unknown,
   *   timeLimitMinutes?: string }} [o]
   */
  const upload = (
    a,
    {
      file = pdf,
      type = 'application/pdf',
      token = true,
      structure = STRUCTURE,
      timeLimitMinutes = '40',
    } = {},
  ) => {
    const req = request(a).post(url);
    if (token) req.set('Authorization', `Bearer ${signToken()}`);
    return req
      .field('timeLimitMinutes', timeLimitMinutes)
      .field('structure', JSON.stringify(structure), { contentType: 'application/json' })
      .attach('file', file, { filename: 'зразок.pdf', contentType: type });
  };

  it('201; file, event, limit and parsed structure reach the service', async () => {
    /** @type {any[]} */ let args = [];
    check(await upload(await app(async (...a) => ((args = a), SOURCE_TEST))), 201);
    expect(args[2]).toBe(EVENT_ID);
    expect(args[3]).toMatchObject({ originalName: 'зразок.pdf', size: pdf.length });
    expect(args[4]).toEqual({ timeLimitMinutes: 40, structure: STRUCTURE });
  });

  it.each([
    ['structure is not JSON', { structure: undefined, raw: '{' }],
    ['empty structure', { structure: [] }],
    ['questionCount 0', { structure: [{ ...STRUCTURE[0], questionCount: 0 }] }],
    ['unknown question type', { structure: [{ ...STRUCTURE[0], questionType: 'open' }] }],
    ['time limit 241', { timeLimitMinutes: '241' }],
  ])('%s → 400', async (_n, o) => {
    const a = await app(async () => SOURCE_TEST);
    const req =
      'raw' in o
        ? request(a)
            .post(url)
            .set('Authorization', `Bearer ${signToken()}`)
            .field('timeLimitMinutes', '40')
            .field('structure', String(o.raw))
            .attach('file', pdf, { filename: 'x.pdf', contentType: 'application/pdf' })
        : upload(a, /** @type {any} */ (o));
    check(await req, 400);
  });

  it('structure as an application/json part with a file name (FormData Blob) → 201', async () => {
    /** @type {any[]} */ let args = [];
    const res = await request(await app(async (...a) => ((args = a), SOURCE_TEST)))
      .post(url)
      .set('Authorization', `Bearer ${signToken()}`)
      .field('timeLimitMinutes', '40')
      .attach('structure', Buffer.from(JSON.stringify(STRUCTURE)), {
        filename: 'blob',
        contentType: 'application/json',
      })
      .attach('file', pdf, { filename: 'x.pdf', contentType: 'application/pdf' });
    check(res, 201);
    expect(args[4]).toEqual({ timeLimitMinutes: 40, structure: STRUCTURE });
  });

  it('structure part of another type or an unexpected file part → 400 with pointer', async () => {
    const a = await app(async () => SOURCE_TEST);
    const auth = { Authorization: `Bearer ${signToken()}` };
    const wrongType = await request(a)
      .post(url)
      .set(auth)
      .field('timeLimitMinutes', '40')
      .attach('structure', Buffer.from('[]'), { filename: 's.txt', contentType: 'text/plain' })
      .attach('file', pdf, { filename: 'x.pdf', contentType: 'application/pdf' });
    check(wrongType, 400);
    expect(wrongType.body.errors[0].pointer).toBe('/structure');
    const extra = await request(a)
      .post(url)
      .set(auth)
      .attach('note', pdf, { filename: 'n.pdf', contentType: 'application/pdf' });
    check(extra, 400);
    expect(extra.body.errors[0].pointer).toBe('/note');
  });

  it('no file part → 400', async () => {
    const res = await request(await app(async () => SOURCE_TEST))
      .post(url)
      .set('Authorization', `Bearer ${signToken()}`)
      .field('timeLimitMinutes', '40')
      .field('structure', JSON.stringify(STRUCTURE));
    check(res, 400);
  });

  it('without access token → 401; not a member → 403; deleted course → 404', async () => {
    check(await upload(await app(async () => SOURCE_TEST), { token: false }), 401);
    check(
      await upload(await app(async () => SOURCE_TEST, { roleInCourse: async () => null })),
      403,
    );
    check(
      await upload(
        await app(async () => SOURCE_TEST, {
          roleInCourse: throwing(new DomainError('not-found')),
        }),
      ),
      404,
    );
  });

  it('file over 10 MB → 413; not a PDF → 415', async () => {
    const a = await app(async () => SOURCE_TEST);
    check(await upload(a, { file: Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]) }), 413);
    check(await upload(a, { type: 'text/plain' }), 415);
  });

  it.each(['pdf-no-text-layer', 'pdf-too-long', 'invalid-reference'])('%s → 422', async (type) => {
    const res = await upload(await app(throwing(new DomainError(/** @type {any} */ (type)))));
    check(res, 422);
    expect(res.body.type).toBe(`/problems/${type}`);
  });

  it('outdated X-App-Version → 426; 21st upload within an hour → 429', async () => {
    const a = await app(async () => SOURCE_TEST);
    check(await upload(a).set('X-App-Version', '0.0.1'), 426);
    for (let i = 0; i < 20; i++) expect((await upload(a)).status).toBe(201);
    check(await upload(a), 429);
  });

  it('unexpected error → 500, PostgreSQL unavailable → 503', async () => {
    check(await upload(await app(throwing(new Error('boom')))), 500);
    check(
      await upload(await app(throwing(new DomainError('service-unavailable', { retryAfter: 1 })))),
      503,
    );
  });

  it('covers every status declared in openapi.yaml', () => {
    expect([...covered].sort()).toEqual(declared.sort());
  });
});

describe('startAttempt mode=mock_test (SRS-FUN-36)', () => {
  const body = { mode: 'mock_test', courseId: COURSE_ID, controlEventId: EVENT_ID };
  const ATTEMPT = {
    id: ATTEMPT_ID,
    mode: 'mock_test',
    status: 'in_progress',
    courseId: COURSE_ID,
    controlEventId: EVENT_ID,
    startedAt: AT,
    deadlineAt: '2026-12-11T09:55:00.000Z',
    finishedAt: null,
    questions: [
      {
        questionId: SOURCE_ID,
        topicId: TOPIC_ID,
        position: 1,
        type: 'single',
        stem: 'Що вимагає 3НФ?',
        options: [
          { id: MOCK_ID, text: 'Немає транзитивних залежностей' },
          { id: STUDENT_ID, text: 'Немає повторюваних груп' },
        ],
      },
    ],
    answers: [],
  };
  /** @param {() => Promise<unknown>} impl */
  const start = async (impl) =>
    request(
      await createTestApp({
        mockTestService: { start: impl },
        testDeliveryService: { start: throwing(new Error('wrong service')) },
      }),
    )
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${signToken()}`)
      .send(body);

  it('201 with Location; MockTestService gets the student and the body', async () => {
    /** @type {any[]} */ let args = [];
    const res = await start(async (...a) => ((args = a), ATTEMPT));
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/v1/attempts/${ATTEMPT_ID}`);
    assertMatchesContract(op('startAttempt'), res);
    expect(args[1]).toEqual(body);
  });

  it.each([
    ['forbidden', 403],
    ['not-found', 404],
    ['attempt-in-progress', 409],
    ['mock-test-closed', 422],
    ['insufficient-question-pool', 422],
  ])('%s → %s', async (type, status) => {
    const res = await start(throwing(new DomainError(/** @type {any} */ (type))));
    expect(res.status).toBe(status);
    expect(res.body.type).toBe(`/problems/${type}`);
    assertMatchesContract(op('startAttempt'), res);
  });
});

describe('createGenerationJob type=mock_questions (SRS-FUN-31)', () => {
  it('202: items carry every batch job, Location points to the first', async () => {
    const job = (/** @type {number} */ n) => ({
      id: n === 1 ? MOCK_ID : ATTEMPT_ID,
      courseId: COURSE_ID,
      type: 'mock_questions',
      status: 'queued',
      generationNo: 1,
      questionCount: null,
      batchNo: n,
      attemptsMade: 0,
      error: null,
      draftsCount: 0,
      createdAt: AT,
      startedAt: null,
      finishedAt: null,
    });
    /** @type {any[]} */ let args = [];
    const app = await createTestApp({
      generationJobService: {
        create: async (/** @type {any[]} */ ...a) => ((args = a), [job(1), job(2)]),
      },
    });
    const res = await request(app)
      .post(`/api/v1${C}/generation-jobs`)
      .set('Authorization', `Bearer ${signToken()}`)
      .set('Idempotency-Key', randomUUID())
      .send({ type: 'mock_questions', sourceTestId: SOURCE_ID });
    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/api/v1${C}/generation-jobs/${MOCK_ID}`);
    expect(res.body.items.map((/** @type {any} */ j) => j.batchNo)).toEqual([1, 2]);
    assertMatchesContract(op('createGenerationJob'), res);
    expect(args[2]).toEqual({ type: 'mock_questions', sourceTestId: SOURCE_ID, regenerate: false });
  });
});
