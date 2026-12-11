// Зріз 6 «Лекції, генерація питань і модерація» ↔ docs/api/openapi.yaml: кожна операція —
// успіх і кожен оголошений код помилки (набір перевірок — tests/helpers/slice.js), плюс
// multipart-завантаження PDF (UploadMiddleware, SRS-NFR-SEC-07), заголовок Idempotency-Key,
// 202 + Location і Retry-After для budget-exceeded. Бізнес-логіку на реальних PostgreSQL і
// Redis перевіряє tests/integration/generation.test.js.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { BudgetExceededError, DomainError } from '../../src/core/errors/index.js';
import { COURSE_ID, createTestApp, signToken } from '../helpers/app.js';
import { assertMatchesContract } from '../helpers/contract.js';
import { operations } from '../helpers/openapi.js';
import { makePdf } from '../helpers/pdf.js';
import { contractSlice, throwing } from '../helpers/slice.js';

const TOPIC_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a94';
const MATERIAL_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a97';
const JOB_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a98';
const QUESTION_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a96';
const KEY = randomUUID(); // Idempotency-Key генерується під час тесту, без літерала у вихідному коді
const AT = '2026-12-11T09:15:00.000Z';
const C = `/courses/${COURSE_ID}`;

const JOB = {
  id: JOB_ID,
  courseId: COURSE_ID,
  type: 'lecture_test',
  status: 'queued',
  generationNo: 1,
  questionCount: 10,
  batchNo: null,
  attemptsMade: 0,
  error: null,
  draftsCount: 0,
  createdAt: AT,
  startedAt: null,
  finishedAt: null,
};
const MATERIAL = {
  id: MATERIAL_ID,
  topicId: TOPIC_ID,
  fileName: 'lecture-05.pdf',
  sizeBytes: 2048,
  pageCount: 2,
  textTokens: 15,
  uploadedAt: AT,
};
const QUESTION = {
  id: QUESTION_ID,
  topicId: TOPIC_ID,
  type: 'single',
  status: 'approved',
  source: 'lecture',
  stem: 'Що усуває `3НФ`?',
  explanation: null,
  options: [
    {
      id: `${QUESTION_ID.slice(0, -1)}0`,
      text: 'Транзитивні залежності',
      isCorrect: true,
      position: 1,
    },
    {
      id: `${QUESTION_ID.slice(0, -1)}1`,
      text: 'Повторювані групи',
      isCorrect: false,
      position: 2,
    },
  ],
  version: 2,
  generationJobId: JOB_ID,
  rejectReason: null,
  replacesQuestionId: null,
  createdAt: AT,
};
const page = (/** @type {unknown[]} */ items) => ({
  items,
  page: 1,
  limit: 20,
  total: items.length,
});

/** @type {import('../helpers/slice.js').Slice} */
const SLICE = {
  createGenerationJob: {
    method: 'post',
    path: `${C}/generation-jobs`,
    body: {
      type: 'lecture_test',
      lectureMaterialId: MATERIAL_ID,
      questionCount: 10,
      regenerate: false,
    },
    headers: { 'Idempotency-Key': KEY },
    service: 'generationJobService',
    fn: 'create',
    result: [JOB],
    guard: true,
    // 429 budget-exceeded з Retry-After — окремий тест нижче.
    errors: {
      404: ['not-found'],
      409: ['idempotency-key-in-progress'],
      422: ['idempotency-key-mismatch', 'invalid-reference'],
    },
  },
  listGenerationJobs: {
    method: 'get',
    path: `${C}/generation-jobs`,
    query: '?status=done&page=1',
    service: 'generationJobService',
    fn: 'list',
    result: page([
      { ...JOB, status: 'done', attemptsMade: 1, draftsCount: 10, startedAt: AT, finishedAt: AT },
    ]),
    guard: true,
    errors: { 404: ['not-found'] },
  },
  getGenerationJob: {
    method: 'get',
    path: `${C}/generation-jobs/${JOB_ID}`,
    service: 'generationJobService',
    fn: 'get',
    result: { ...JOB, status: 'dead', attemptsMade: 3, error: 'llm-unavailable', finishedAt: AT },
    guard: true,
    errors: { 404: ['not-found'] },
  },
  getGenerationBudget: {
    method: 'get',
    path: `${C}/generation-budget`,
    service: 'budgetGuard',
    fn: 'status',
    result: {
      dailyLimitUsd: 2,
      dailyUsedUsd: 0.4123,
      courseLimitUsd: 0.5,
      courseUsedUsd: 0.0912,
      resetsAt: '2026-12-12T00:00:00.000Z',
    },
    guard: true,
    errors: { 404: ['not-found'] },
  },
  approveQuestion: {
    method: 'post',
    path: `${C}/questions/${QUESTION_ID}/approval`,
    body: { version: 1 },
    service: 'moderationService',
    fn: 'approveQuestion',
    result: QUESTION,
    guard: true,
    errors: { 404: ['not-found'], 409: ['version-conflict', 'question-not-draft'] },
  },
  rejectQuestion: {
    method: 'post',
    path: `${C}/questions/${QUESTION_ID}/rejection`,
    body: { version: 1, reason: 'Дистрактор не відповідає темі лекції.' },
    service: 'moderationService',
    fn: 'rejectQuestion',
    result: {
      ...QUESTION,
      status: 'rejected',
      rejectReason: 'Дистрактор не відповідає темі лекції.',
    },
    guard: true,
    errors: { 404: ['not-found'], 409: ['version-conflict', 'question-not-draft'] },
  },
  approveQuestions: {
    method: 'post',
    path: `${C}/question-approvals`,
    body: { items: [{ questionId: QUESTION_ID, version: 1 }] },
    service: 'moderationService',
    fn: 'approveQuestions',
    result: { approved: 1 },
    guard: true,
    errors: { 404: ['not-found'], 409: ['version-conflict'] },
  },
  listLectureMaterials: {
    method: 'get',
    path: `${C}/lecture-materials`,
    query: '?page=1&limit=20',
    service: 'courseService',
    fn: 'listLectureMaterials',
    result: page([MATERIAL]),
    guard: true,
    errors: { 404: ['not-found'] },
  },
  deleteLectureMaterial: {
    method: 'delete',
    path: `${C}/lecture-materials/${MATERIAL_ID}`,
    service: 'courseService',
    fn: 'deleteLectureMaterial',
    guard: true,
    errors: { 404: ['not-found'], 409: ['has-dependencies'] },
  },
};

const { appWith, describeOperations } = contractSlice(SLICE);

it('slice covers every Generation operation, lecture materials and draft moderation', () => {
  const generation = operations()
    .filter((o) => o.op.tags?.includes('Generation'))
    .map((o) => o.operationId);
  expect(generation.every((id) => id in SLICE)).toBe(true);
});

describeOperations();

describe('createGenerationJob: HTTP specifics', () => {
  const url = `/api/v1${C}/generation-jobs`;
  const auth = { Authorization: `Bearer ${signToken()}` };

  it('202 with Location of the job; questionCount and regenerate default to 10 and false', async () => {
    /** @type {any[]} */ let args = [];
    const app = await appWith('createGenerationJob', async (...a) => ((args = a), [JOB]));
    const res = await request(app)
      .post(url)
      .set(auth)
      .set('Idempotency-Key', KEY)
      .send({ type: 'lecture_test', lectureMaterialId: MATERIAL_ID });
    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/api/v1${C}/generation-jobs/${JOB_ID}`);
    expect(args[2]).toEqual({
      type: 'lecture_test',
      lectureMaterialId: MATERIAL_ID,
      questionCount: 10,
      regenerate: false,
    });
    expect(args[3]).toMatchObject({ idempotencyKey: KEY });
  });

  it.each([
    ['missing', undefined],
    ['not a UUID', 'abc'],
  ])('Idempotency-Key %s → 400', async (_n, key) => {
    const app = await appWith('createGenerationJob', async () => [JOB]);
    const req = request(app).post(url).set(auth);
    if (key) req.set('Idempotency-Key', key);
    const res = await req.send(SLICE.createGenerationJob.body);
    expect(res.status).toBe(400);
    expect(res.body.errors[0].pointer).toBe('/headers/Idempotency-Key');
  });

  it.each([{ questionCount: 4 }, { questionCount: 21 }, { type: 'scenario' }])(
    'body %o → 400',
    async (patch) => {
      const app = await appWith('createGenerationJob', async () => [JOB]);
      const res = await request(app)
        .post(url)
        .set(auth)
        .set('Idempotency-Key', KEY)
        .send({ ...SLICE.createGenerationJob.body, ...patch });
      expect(res.status).toBe(400);
    },
  );

  it('budget exceeded → 429 budget-exceeded with Retry-After until 00:00 UTC', async () => {
    const op = /** @type {any} */ (
      operations().find((o) => o.operationId === 'createGenerationJob')
    );
    const app = await appWith('createGenerationJob', throwing(new BudgetExceededError(3600)));
    const res = await request(app)
      .post(url)
      .set(auth)
      .set('Idempotency-Key', KEY)
      .send(SLICE.createGenerationJob.body);
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('3600');
    expect(res.body.type).toBe('/problems/budget-exceeded');
    assertMatchesContract(op, res);
  });
});

describe('approveQuestions: QuestionBulkApproval', () => {
  it.each([
    ['empty items', { items: [] }],
    [
      '101 items',
      {
        items: Array.from({ length: 101 }, (_, i) => ({
          questionId: `${QUESTION_ID.slice(0, -3)}${String(i).padStart(3, '0')}`,
          version: 1,
        })),
      },
    ],
    [
      'duplicate question',
      {
        items: [
          { questionId: QUESTION_ID, version: 1 },
          { questionId: QUESTION_ID, version: 1 },
        ],
      },
    ],
  ])('%s → 400', async (_n, body) => {
    const app = await appWith('approveQuestions', async () => ({ approved: 1 }));
    const res = await request(app)
      .post(`/api/v1${C}/question-approvals`)
      .set('Authorization', `Bearer ${signToken()}`)
      .send(body);
    expect(res.status).toBe(400);
  });
});

describe('uploadLectureMaterial (multipart, SRS-NFR-SEC-07)', () => {
  const op = /** @type {any} */ (
    operations().find((o) => o.operationId === 'uploadLectureMaterial')
  );
  const declared = Object.keys(op.op.responses).map(Number);
  const url = `/api/v1${C}/topics/${TOPIC_ID}/lecture-materials`;
  const pdf = makePdf(['Normal forms']);
  /** @type {Set<number>} */
  const covered = new Set();
  /** @param {import('supertest').Response} res @param {number} status */
  const check = (res, status) => {
    expect(res.status, res.text).toBe(status);
    assertMatchesContract(op, res);
    covered.add(status);
  };
  /** @param {() => Promise<unknown>} impl @param {object} [options] */
  const app = (impl, options = {}) =>
    createTestApp({ courseService: { uploadLectureMaterial: impl }, ...options });
  /** @param {import('express').Express} a */
  const upload = (
    a,
    { file = pdf, type = 'application/pdf', name = 'lecture-05.pdf', token = true } = {},
  ) => {
    const req = request(a).post(url);
    if (token) req.set('Authorization', `Bearer ${signToken()}`);
    return req.attach('file', file, { filename: name, contentType: type });
  };

  it('201 with metadata; temporary file, UTF-8 file name and size reach the service', async () => {
    /** @type {any[]} */ let args = [];
    const res = await upload(await app(async (...a) => ((args = a), MATERIAL)), {
      name: 'лекція-05.pdf',
    });
    check(res, 201);
    expect(args[2]).toBe(TOPIC_ID);
    expect(args[3]).toMatchObject({ originalName: 'лекція-05.pdf', size: pdf.length });
    expect(res.headers.location).toBeUndefined();
  });

  it('no file part or an extra field → 400', async () => {
    const a = await app(async () => MATERIAL);
    const noFile = request(a)
      .post(url)
      .set('Authorization', `Bearer ${signToken()}`)
      .field('note', 'x');
    check(await noFile, 400);
    check(await upload(a).field('note', 'x'), 400);
  });

  it('without access token → 401', async () => {
    check(await upload(await app(async () => MATERIAL), { token: false }), 401);
  });

  it('CourseRoleGuard: not a member → 403, deleted course → 404', async () => {
    check(await upload(await app(async () => MATERIAL, { roleInCourse: async () => null })), 403);
    check(
      await upload(
        await app(async () => MATERIAL, { roleInCourse: throwing(new DomainError('not-found')) }),
      ),
      404,
    );
  });

  it('file over 10 MB → 413', async () => {
    const big = Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]);
    check(await upload(await app(async () => MATERIAL), { file: big }), 413);
  });

  it('wrong MIME type or no %PDF signature → 415', async () => {
    const a = await app(async () => MATERIAL);
    check(await upload(a, { type: 'text/plain' }), 415);
    check(await upload(a, { file: Buffer.from('<html>not a pdf</html>') }), 415);
  });

  it.each(['pdf-no-text-layer', 'pdf-too-long', 'invalid-reference'])('%s → 422', async (type) => {
    const res = await upload(await app(throwing(new DomainError(/** @type {any} */ (type)))));
    check(res, 422);
    expect(res.body.type).toBe(`/problems/${type}`);
  });

  it('outdated X-App-Version → 426', async () => {
    check(await upload(await app(async () => MATERIAL)).set('X-App-Version', '0.0.1'), 426);
  });

  it('21st upload within an hour → 429 with Retry-After', async () => {
    const a = await app(async () => MATERIAL);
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
