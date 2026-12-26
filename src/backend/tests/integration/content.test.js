// Зріз 3 на справжніх PostgreSQL (роль recall_app) і Redis: HTTP-конвеєр → CourseService,
// ModerationService → PgCourseRepository, PgQuestionWriteRepository, PgQuestionReadRepository.
// Порядок і архівація тем, M:N тем і заходів, 409 за залежностей, ручні питання, редагування і
// вилучення з voided, резерв питань зразка, відсутність is_correct у читанні для студента
// (SRS-FUN-07, SRS-FUN-08, SRS-FUN-12, SRS-FUN-14, SRS-FUN-36, SRS-FUN-56, SRS-FUN-63,
// SRS-FUN-64, SRS-FUN-78).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { kyivToday } from '../../src/core/modules/courses/index.js';
import { createApp } from '../../src/inbound/http/app.js';
import {
  createTokenIssuer,
  createTokenVerifier,
} from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { createRedis } from '../../src/outbound/queue/bullmqJobQueue.js';
import { SESSION_ID, TEST_ENV } from '../helpers/app.js';
import { request } from '../helpers/contract.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, freshSchema, TEST_REDIS_URL, truncateAll } from '../helpers/db.js';
import {
  createAnswer,
  createAttempt,
  createControlEvent,
  createQuestion,
  createSourceTest,
  createUser,
} from '../helpers/factory.js';

const issuer = createTokenIssuer(TEST_ENV);
const DAY = 86_400_000;
const date = (/** @type {number} */ days) => kyivToday(new Date(Date.now() + days * DAY));

/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let appDb;
/** @type {import('ioredis').Redis} */ let redis;
/** @type {import('express').Express} */ let app;
/** @type {ReturnType<typeof createRepositories>} */ let repos;

beforeAll(async () => {
  db = await freshSchema();
  appDb = connect('app');
  redis = createRedis(TEST_REDIS_URL, () => {});
  const tm = new PgTransactionManager(appDb);
  repos = createRepositories(tm);
  const logger = createLogger({ name: 'test', level: 'silent' });
  const core = createCore(
    { ...fakeAdapters(), transactionManager: tm, ...repos, logger, accessTokenIssuer: issuer },
    TEST_CORE_CONFIG,
  );
  app = await createApp({
    core,
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: createRateLimiters(redis),
    minAppVersion: '1.0.0',
  });
});
afterAll(async () => {
  await redis.quit();
  await appDb.destroy();
  await db.destroy();
});
beforeEach(async () => {
  await truncateAll(db);
  await redis.flushdb();
});

/** Клієнт API від імені користувача. @param {string} userId */
const as = (userId) => {
  const auth = { Authorization: `Bearer ${issuer.issue(userId, SESSION_ID)}` };
  return {
    get: (/** @type {string} */ p) => request(app).get(`/api/v1${p}`).set(auth),
    del: (/** @type {string} */ p) => request(app).delete(`/api/v1${p}`).set(auth),
    post: (/** @type {string} */ p, /** @type {object} */ b) =>
      request(app).post(`/api/v1${p}`).set(auth).send(b),
    patch: (/** @type {string} */ p, /** @type {object} */ b) =>
      request(app).patch(`/api/v1${p}`).set(auth).send(b),
  };
};

/**
 * Курс викладача з темами A, B, C, співвикладач і студент.
 * @returns {Promise<{ owner: string, co: string, student: string, course: string,
 *   topics: Record<'A' | 'B' | 'C', string> }>}
 */
async function course() {
  const owner = await createUser(db, { email: 'teacher@chnu.edu.ua' });
  const co = await createUser(db, { email: 'co@chnu.edu.ua' });
  const student = await createUser(db, { email: 'student@chnu.edu.ua' });
  const res = await as(owner).post('/courses', {
    title: 'Бази даних',
    topics: [{ title: 'A' }, { title: 'B' }, { title: 'C' }],
  });
  const id = res.body.id;
  await db
    .insertInto('course_members')
    .values([
      { course_id: id, user_id: co, role: 'co_instructor' },
      { course_id: id, user_id: student, role: 'student' },
    ])
    .execute();
  const rows = await db
    .selectFrom('topics')
    .select(['id', 'title'])
    .where('course_id', '=', id)
    .execute();
  return {
    owner,
    co,
    student,
    course: id,
    topics: /** @type {any} */ (Object.fromEntries(rows.map((t) => [t.title, t.id]))),
  };
}

/** Чужий курс з однією темою. */
async function foreignTopic() {
  const other = await createUser(db, { email: 'other@chnu.edu.ua' });
  const res = await as(other).post('/courses', {
    title: 'Алгоритми',
    topics: [{ title: 'Графи' }],
  });
  const topic = await db
    .selectFrom('topics')
    .select('id')
    .where('course_id', '=', res.body.id)
    .executeTakeFirstOrThrow();
  return /** @type {string} */ (topic.id);
}

const audit = (/** @type {string} */ entity) =>
  db
    .selectFrom('audit_log')
    .select(['actor_id', 'action', 'entity_id'])
    .where('entity', '=', entity)
    .orderBy('at')
    .execute();

const titles = async (/** @type {string} */ userId, /** @type {string} */ path) =>
  (await as(userId).get(path)).body.items.map((/** @type {any} */ t) => `${t.position}:${t.title}`);

describe('topics: order and archiving (SRS-FUN-07, SRS-FUN-64)', () => {
  it('insert and move keep positions dense 1…n', async () => {
    const { owner, co, course: c, topics } = await course();
    const created = await as(co).post(`/courses/${c}/topics`, { title: 'D', position: 1 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ title: 'D', position: 1, archivedAt: null });
    expect(await titles(owner, `/courses/${c}/topics`)).toEqual(['1:D', '2:A', '3:B', '4:C']);

    const moved = await as(owner).patch(`/courses/${c}/topics/${topics.C}`, { position: 2 });
    expect(moved.body).toMatchObject({ title: 'C', position: 2 });
    expect(await titles(owner, `/courses/${c}/topics`)).toEqual(['1:D', '2:C', '3:A', '4:B']);

    await as(owner).post(`/courses/${c}/topics`, { title: 'E', position: 99 });
    expect(await titles(owner, `/courses/${c}/topics`)).toEqual([
      '1:D',
      '2:C',
      '3:A',
      '4:B',
      '5:E',
    ]);
  });

  it('archived topic keeps its questions; hidden by default, unarchive restores it', async () => {
    const { owner, student, course: c, topics } = await course();
    const q = await createQuestion(db, c, owner, { topicId: topics.A, status: 'approved' });
    const archived = await as(owner).patch(`/courses/${c}/topics/${topics.A}`, { archived: true });
    expect(archived.status).toBe(200);
    expect(archived.body.archivedAt).toEqual(expect.any(String));
    expect(await titles(student, `/courses/${c}/topics`)).toEqual(['2:B', '3:C']);
    expect(await titles(student, `/courses/${c}/topics?includeArchived=true`)).toEqual([
      '1:A',
      '2:B',
      '3:C',
    ]);
    expect(
      await db.selectFrom('questions').select('id').where('id', '=', q).execute(),
    ).toHaveLength(1);

    const restored = await as(owner).patch(`/courses/${c}/topics/${topics.A}`, {
      archived: false,
      title: 'A2',
    });
    expect(restored.body).toMatchObject({ title: 'A2', archivedAt: null });
    expect((await audit('topic')).map((e) => e.action)).toEqual(['archive', 'update', 'unarchive']);
  });

  it('topic of another course → 404; student cannot change topics → 403', async () => {
    const { owner, student, course: c, topics } = await course();
    const alien = await foreignTopic();
    expect((await as(owner).patch(`/courses/${c}/topics/${alien}`, { title: 'X' })).status).toBe(
      404,
    );
    expect(
      (await as(student).patch(`/courses/${c}/topics/${topics.A}`, { title: 'X' })).status,
    ).toBe(403);
  });
});

describe('control events: topics M:N and deletion (SRS-FUN-08, SRS-FUN-64)', () => {
  /** @param {string} userId @param {string} c @param {object} body */
  const create = (userId, c, body) =>
    as(userId).post(`/courses/${c}/control-events`, {
      type: 'module',
      title: 'Модульна контрольна',
      eventDate: date(10),
      ...body,
    });

  it('a topic belongs to several events; list ordered by date, topics by position', async () => {
    const { owner, student, course: c, topics } = await course();
    const exam = await create(owner, c, {
      type: 'exam',
      title: 'Екзамен',
      eventDate: date(30),
      topicIds: [topics.C, topics.A, topics.B],
    });
    const module = await create(owner, c, { topicIds: [topics.B, topics.A] });
    expect(exam.status).toBe(201);
    expect(exam.body).toMatchObject({ type: 'exam', title: 'Екзамен', eventDate: date(30) });
    expect(exam.body.topicIds).toEqual([topics.A, topics.B, topics.C]);

    const list = await as(student).get(`/courses/${c}/control-events`);
    expect(list.body).toMatchObject({ page: 1, limit: 20, total: 2 });
    expect(list.body.items.map((/** @type {any} */ e) => e.id)).toEqual([
      module.body.id,
      exam.body.id,
    ]);
    const links = await db.selectFrom('control_event_topics').selectAll().execute();
    expect(links.filter((l) => l.topic_id === topics.A)).toHaveLength(2);

    const updated = await as(owner).patch(`/courses/${c}/control-events/${module.body.id}`, {
      title: 'МКР 1',
      topicIds: [topics.C],
    });
    expect(updated.body).toMatchObject({ title: 'МКР 1', topicIds: [topics.C], type: 'module' });
    expect(await db.selectFrom('control_event_topics').selectAll().execute()).toHaveLength(4);
  });

  it('topic of another course or archived topic → 422 invalid-reference', async () => {
    const { owner, course: c, topics } = await course();
    const alien = await foreignTopic();
    const res = await create(owner, c, { topicIds: [topics.A, alien] });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      type: '/problems/invalid-reference',
      errors: [{ pointer: '/topicIds/1', detail: expect.any(String) }],
    });
    await as(owner).patch(`/courses/${c}/topics/${topics.B}`, { archived: true });
    expect((await create(owner, c, { topicIds: [topics.B] })).status).toBe(422);
    expect(await db.selectFrom('control_events').selectAll().execute()).toHaveLength(0);
  });

  it('deletion only without source tests, mock test attempts; links cascade', async () => {
    const { owner, student, course: c, topics } = await course();
    const ids = [];
    for (let i = 0; i < 3; i++)
      ids.push((await create(owner, c, { topicIds: [topics.A] })).body.id);
    const [withSample, withAttempt, free] = ids;
    await createSourceTest(db, { courseId: c, controlEventId: withSample, uploadedBy: owner });
    await createAttempt(db, {
      userId: student,
      mode: 'mock_test',
      courseId: c,
      controlEventId: withAttempt,
      status: 'finished',
    });
    for (const id of [withSample, withAttempt]) {
      const res = await as(owner).del(`/courses/${c}/control-events/${id}`);
      expect(res.status).toBe(409);
      expect(res.body.type).toBe('/problems/has-dependencies');
    }
    expect((await as(owner).del(`/courses/${c}/control-events/${free}`)).status).toBe(204);
    expect((await as(owner).del(`/courses/${c}/control-events/${free}`)).status).toBe(404);
    const links = await db.selectFrom('control_event_topics').select('control_event_id').execute();
    expect(links.map((l) => l.control_event_id).sort()).toEqual([withSample, withAttempt].sort());
    expect((await audit('control_event')).map((e) => e.action)).toEqual([
      'create',
      'create',
      'create',
      'delete',
    ]);
  });
});

describe('manual questions (SRS-FUN-56, SRS-FUN-78, SRS-FUN-12)', () => {
  const OPTIONS = [
    { text: 'Немає транзитивних залежностей', isCorrect: true },
    { text: 'Немає повторюваних груп', isCorrect: false },
  ];
  const STEM = 'Що вимагає третя нормальна форма від відношення?';

  it('approved at once with the author as approver; audit entry; Markdown kept', async () => {
    const { co, course: c, topics } = await course();
    const stem = 'Що виведе код?\n```sql\nSELECT 1;\n```';
    const res = await as(co).post(`/courses/${c}/questions`, {
      topicId: topics.A,
      type: 'single',
      stem,
      explanation: 'Див. `SELECT`.',
      options: OPTIONS,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'approved',
      source: 'manual',
      version: 1,
      stem,
      duplicateOfId: null,
      replacesQuestionId: null,
      generationJobId: null,
    });
    expect(res.body.options.map((/** @type {any} */ o) => [o.position, o.isCorrect])).toEqual([
      [1, true],
      [2, false],
    ]);
    const row = await db
      .selectFrom('questions')
      .select(['created_by', 'approved_by', 'approved_at'])
      .where('id', '=', res.body.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ created_by: co, approved_by: co, approved_at: expect.any(Date) });
    expect(await audit('question')).toEqual([
      { actor_id: co, action: 'create', entity_id: res.body.id },
    ]);
  });

  it('similar question in the same topic → duplicateOfId, still saved', async () => {
    const { owner, course: c, topics } = await course();
    const body = { topicId: topics.A, type: 'single', stem: STEM, options: OPTIONS };
    const first = await as(owner).post(`/courses/${c}/questions`, body);
    const second = await as(owner).post(`/courses/${c}/questions`, {
      ...body,
      stem: `${STEM} Поясніть.`, // J = 5 / 6 ≈ 0,83
    });
    expect(second.status).toBe(201);
    expect(second.body.duplicateOfId).toBe(first.body.id);
    const otherTopic = await as(owner).post(`/courses/${c}/questions`, {
      ...body,
      topicId: topics.B,
    });
    expect(otherTopic.body.duplicateOfId).toBeNull();
  });

  it('archived topic, foreign topic, invalid options → nothing saved', async () => {
    const { owner, course: c, topics } = await course();
    await as(owner).patch(`/courses/${c}/topics/${topics.C}`, { archived: true });
    const body = { type: 'single', stem: STEM, options: OPTIONS };
    for (const topicId of [topics.C, await foreignTopic()]) {
      const res = await as(owner).post(`/courses/${c}/questions`, { ...body, topicId });
      expect(res.status).toBe(422);
      expect(res.body.errors[0].pointer).toBe('/topicId');
    }
    const twoCorrect = OPTIONS.map((o) => ({ ...o, isCorrect: true }));
    expect(
      (
        await as(owner).post(`/courses/${c}/questions`, {
          ...body,
          topicId: topics.A,
          options: twoCorrect,
        })
      ).status,
    ).toBe(400);
    expect(await db.selectFrom('questions').selectAll().execute()).toHaveLength(0);
  });

  it('list: drafts by default, filters by status and topic; student → 403', async () => {
    const { owner, student, course: c, topics } = await course();
    const draft = await createQuestion(db, c, owner, { topicId: topics.A });
    const approvedA = await createQuestion(db, c, owner, { topicId: topics.A, status: 'approved' });
    await createQuestion(db, c, owner, { topicId: topics.B, status: 'approved' });
    const ids = async (/** @type {string} */ q) =>
      (await as(owner).get(`/courses/${c}/questions${q}`)).body.items.map(
        (/** @type {any} */ x) => x.id,
      );
    expect(await ids('')).toEqual([draft]);
    expect(await ids(`?status=approved&topicId=${topics.A}`)).toEqual([approvedA]);
    expect((await as(owner).get(`/courses/${c}/questions?status=approved`)).body.total).toBe(2);
    expect((await as(student).get(`/courses/${c}/questions?status=approved`)).status).toBe(403);
  });
});

describe('editing and retirement (SRS-FUN-28, SRS-FUN-63)', () => {
  it('approved: text fields only, version + 1, stale version → 409', async () => {
    const { owner, course: c, topics } = await course();
    const id = await createQuestion(db, c, owner, { topicId: topics.A, status: 'approved' });
    const path = `/courses/${c}/questions/${id}`;
    const res = await as(owner).patch(path, {
      version: 1,
      stem: 'Оновлене формулювання',
      explanation: 'Пояснення',
      options: [
        { text: 'ТАК!', isCorrect: true },
        { text: 'Ні', isCorrect: false },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      version: 2,
      stem: 'Оновлене формулювання',
      status: 'approved',
    });
    expect(res.body.options[0]).toMatchObject({ text: 'ТАК!', isCorrect: true });

    const stale = await as(owner).patch(path, { version: 1, stem: 'x' });
    expect(stale.status).toBe(409);
    expect(stale.body.type).toBe('/problems/version-conflict');
    for (const patch of [
      { type: 'multi' },
      { topicId: topics.B },
      {
        options: [
          { text: 'Так', isCorrect: false },
          { text: 'Ні', isCorrect: true },
        ],
      },
    ]) {
      const denied = await as(owner).patch(path, { version: 2, ...patch });
      expect(denied.status).toBe(422);
      expect(denied.body.type).toBe('/problems/question-not-editable');
    }
    expect(
      (await as(owner).get(`/courses/${c}/questions?status=approved`)).body.items[0].version,
    ).toBe(2);
  });

  it('approved: swapped or substantially changed option texts → 422, nothing saved (BR-07)', async () => {
    const { owner, course: c, topics } = await course();
    const id = await createQuestion(db, c, owner, { topicId: topics.A, status: 'approved' });
    const path = `/courses/${c}/questions/${id}`;
    const texts = (/** @type {string} */ a, /** @type {string} */ b) => ({
      options: [
        { text: a, isCorrect: true },
        { text: b, isCorrect: false },
      ],
    });
    const swapped = await as(owner).patch(path, { version: 1, ...texts('Ні', 'Так') });
    expect(swapped.status).toBe(422);
    expect(swapped.body.type).toBe('/problems/question-not-editable');
    expect(swapped.body.errors.map((/** @type {any} */ e) => e.pointer)).toEqual([
      '/options/0/text',
      '/options/1/text',
    ]);
    const changed = await as(owner).patch(path, { version: 1, ...texts('Так', 'Можливо') });
    expect(changed.status).toBe(422);
    expect(changed.body.errors).toEqual([expect.objectContaining({ pointer: '/options/1/text' })]);
    const rows = await db
      .selectFrom('question_options')
      .select('text')
      .where('question_id', '=', id)
      .orderBy('position')
      .execute();
    expect(rows.map((r) => r.text)).toEqual(['Так', 'Ні']);
  });

  it('draft: type, topic and options change with version check', async () => {
    const { owner, course: c, topics } = await course();
    const id = await createQuestion(db, c, owner, { topicId: topics.A });
    const res = await as(owner).patch(`/courses/${c}/questions/${id}`, {
      version: 1,
      type: 'multi',
      topicId: topics.B,
      options: [
        { text: 'X', isCorrect: true },
        { text: 'Y', isCorrect: true },
        { text: 'Z', isCorrect: false },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'draft',
      type: 'multi',
      topicId: topics.B,
      version: 2,
    });
    expect(res.body.options).toHaveLength(3);
    const single = await as(owner).patch(`/courses/${c}/questions/${id}`, {
      version: 2,
      type: 'single',
    });
    expect(single.status).toBe(400);
  });

  it('retire with voidAnswers: answers voided, question retired; replacement keeps the link', async () => {
    const { owner, student, course: c, topics } = await course();
    const id = await createQuestion(db, c, owner, { topicId: topics.A, status: 'approved' });
    const other = await createQuestion(db, c, owner, { topicId: topics.A, status: 'approved' });
    const attempt = await createAttempt(db, {
      userId: student,
      mode: 'practice',
      courseId: c,
      questionIds: [id, other],
      status: 'finished',
    });
    await createAnswer(db, { attemptId: attempt, questionId: id });
    await createAnswer(db, { attemptId: attempt, questionId: other });

    const path = `/courses/${c}/questions/${id}/retirement`;
    expect((await as(owner).post(path, { version: 1, voidAnswers: true })).status).toBe(204);
    const answers = await db.selectFrom('answers').select(['question_id', 'voided']).execute();
    expect(Object.fromEntries(answers.map((a) => [a.question_id, a.voided]))).toEqual({
      [id]: true,
      [other]: false,
    });
    const row = await db
      .selectFrom('questions')
      .select(['status', 'version', 'approved_by'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ status: 'retired', version: 2, approved_by: owner });
    expect((await as(owner).post(path, { version: 2 })).status).toBe(422);
    expect(
      (await as(owner).patch(`/courses/${c}/questions/${id}`, { version: 2, stem: 'x' })).status,
    ).toBe(422);

    const body = {
      topicId: topics.A,
      type: 'single',
      stem: 'Виправлене питання про нормальні форми',
      options: [
        { text: 'Так', isCorrect: true },
        { text: 'Ні', isCorrect: false },
      ],
    };
    const replacement = await as(owner).post(`/courses/${c}/questions`, {
      ...body,
      replacesQuestionId: id,
    });
    expect(replacement.status).toBe(201);
    expect(replacement.body.replacesQuestionId).toBe(id);
    const notRetired = await as(owner).post(`/courses/${c}/questions`, {
      ...body,
      replacesQuestionId: other,
    });
    expect(notRetired.status).toBe(422);
    expect(notRetired.body.errors[0].pointer).toBe('/replacesQuestionId');
    expect((await audit('question')).map((e) => e.action)).toEqual(['retire', 'create']);
  });

  it('retire without voidAnswers keeps answers; draft cannot be retired', async () => {
    const { owner, student, course: c, topics } = await course();
    const id = await createQuestion(db, c, owner, { topicId: topics.A, status: 'approved' });
    const draft = await createQuestion(db, c, owner, { topicId: topics.A });
    const attempt = await createAttempt(db, {
      userId: student,
      mode: 'practice',
      courseId: c,
      questionIds: [id],
      status: 'finished',
    });
    await createAnswer(db, { attemptId: attempt, questionId: id });
    expect(
      (await as(owner).post(`/courses/${c}/questions/${id}/retirement`, { version: 1 })).status,
    ).toBe(204);
    expect((await db.selectFrom('answers').select('voided').executeTakeFirstOrThrow()).voided).toBe(
      false,
    );
    expect(
      (await as(owner).post(`/courses/${c}/questions/${draft}/retirement`, { version: 1 })).status,
    ).toBe(422);
  });
});

describe('student view (SRS-FUN-14, SRS-FUN-29, SRS-FUN-36)', () => {
  it('student reads topics and events of own courses only', async () => {
    const { owner, student, course: c, topics } = await course();
    await as(owner).post(`/courses/${c}/control-events`, {
      type: 'credit',
      title: 'Залік',
      eventDate: date(5),
      topicIds: [topics.A],
    });
    expect((await as(student).get(`/courses/${c}/topics`)).status).toBe(200);
    expect((await as(student).get(`/courses/${c}/control-events`)).body.total).toBe(1);
    const other = await createUser(db, { email: 'stranger@chnu.edu.ua' });
    expect((await as(other).get(`/courses/${c}/topics`)).status).toBe(403);
    expect((await as(other).get(`/courses/${c}/control-events`)).status).toBe(403);
  });

  it('read repository: approved only, no is_correct, archived topics excluded', async () => {
    const { owner, course: c, topics } = await course();
    const approved = await createQuestion(db, c, owner, { topicId: topics.A, status: 'approved' });
    await createQuestion(db, c, owner, { topicId: topics.A });
    await createQuestion(db, c, owner, { topicId: topics.A, status: 'retired' });
    await createQuestion(db, c, owner, { topicId: topics.B, status: 'approved' });
    await as(owner).patch(`/courses/${c}/topics/${topics.B}`, { archived: true });

    const items = await repos.questionReadRepository.listAvailable({ courseId: c, today: date(0) });
    expect(items.map((q) => q.id)).toEqual([approved]);
    expect(Object.keys(items[0]).sort()).toEqual(['id', 'options', 'stem', 'topic_id', 'type']);
    for (const o of items[0].options)
      expect(Object.keys(o).sort()).toEqual(['id', 'position', 'text']);
    expect(JSON.stringify(items)).not.toMatch(/correct/i);
  });

  it('source_test questions are reserved for the mock test until the event date inclusive', async () => {
    const { owner, course: c, topics } = await course();
    /** @param {number} days */
    const sampleQuestion = async (days) => {
      const event = await createControlEvent(db, c, date(days));
      const sourceTestId = await createSourceTest(db, {
        courseId: c,
        controlEventId: event,
        uploadedBy: owner,
      });
      return createQuestion(db, c, owner, { topicId: topics.A, status: 'approved', sourceTestId });
    };
    const future = await sampleQuestion(3);
    const today = await sampleQuestion(0);
    const past = await sampleQuestion(-1);
    const available = await repos.questionReadRepository.listAvailable({
      courseId: c,
      topicIds: [topics.A],
      today: date(0),
    });
    const ids = available.map((q) => q.id);
    expect(ids).toContain(past);
    expect(ids).not.toContain(today);
    expect(ids).not.toContain(future);
  });
});
