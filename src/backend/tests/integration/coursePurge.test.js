// Остаточне очищення видалених курсів (BR-12, SRS-FUN-66) роллю recall_worker на справжньому
// PostgreSQL і файлах: щодобова задача maintenance видаляє файли і рядки курсу через 30 днів,
// інші курси, облікові записи і журнал дій не змінюються; повтор після збою продовжує очищення.
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../src/composition/createCore.js';
import { createLogger } from '../../src/config/logger.js';
import { createMaintenanceJobHandler } from '../../src/inbound/queue/maintenanceJobHandler.js';
import { createRepositories } from '../../src/outbound/db/repositories/index.js';
import { PgTransactionManager } from '../../src/outbound/db/transactionManager.js';
import { LocalFileStorage } from '../../src/outbound/storage/localFileStorage.js';
import { fakeAdapters, TEST_CORE_CONFIG } from '../helpers/core.js';
import { connect, createCourse, freshSchema, rowCounts, truncateAll } from '../helpers/db.js';
import {
  createAnswer,
  createAttempt,
  createControlEvent,
  createQuestion,
  createSourceTest,
  createTopic,
  createUser,
} from '../helpers/factory.js';

const logger = createLogger({ name: 'test', level: 'silent' });
/** @type {import('kysely').Kysely<any>} */ let db;
/** @type {import('kysely').Kysely<any>} */ let workerDb;
/** @type {string} */ let dir;
/** @type {string} */ let owner;
/** @type {string} */ let student;

beforeAll(async () => {
  db = await freshSchema();
  workerDb = connect('worker');
});
afterAll(() => Promise.all([workerDb.destroy(), db.destroy()]));
beforeEach(async () => {
  await truncateAll(db);
  dir = await mkdtemp(join(tmpdir(), 'recall-purge-'));
  owner = await createUser(db, { email: 'teacher@chnu.edu.ua' });
  student = await createUser(db, { email: 'student@chnu.edu.ua' });
  return () => rm(dir, { recursive: true, force: true });
});

/** Щодобова задача з роллю recall_worker. */
function daily(storage = new LocalFileStorage(dir)) {
  const tm = new PgTransactionManager(workerDb);
  const core = createCore(
    {
      ...fakeAdapters(),
      transactionManager: tm,
      ...createRepositories(tm),
      fileStorage: storage,
      logger,
    },
    TEST_CORE_CONFIG,
  );
  return createMaintenanceJobHandler({ core, logger })(
    /** @type {any} */ ({ id: '1', name: 'maintenance-daily' }),
  );
}

const add = (/** @type {string} */ table, /** @type {object | object[]} */ values) =>
  db.insertInto(table).values(values).execute();
const deleteCourse = (/** @type {string} */ id, /** @type {number} */ days) =>
  db
    .updateTable('courses')
    .set({ deleted_at: new Date(Date.now() - days * 86_400_000) })
    .where('id', '=', id)
    .execute();

/** Курс з рядками в кожній таблиці, що на нього посилається, і двома PDF. */
async function fullCourse() {
  const { id: course } = await createCourse(db, owner);
  await add('course_members', { course_id: course, user_id: student, role: 'student' });
  const code = Array.from(
    { length: 8 },
    () => 'ABCDEFGHJKMNPQRS'[Math.floor(Math.random() * 16)],
  ).join('');
  await add('invite_codes', { course_id: course, code, role: 'student', created_by: owner });
  const topic = await createTopic(db, course);
  const event = await createControlEvent(db, course, '2026-10-01');
  await add('control_event_topics', {
    control_event_id: event,
    topic_id: topic,
    course_id: course,
  });
  const sample = await createSourceTest(db, {
    courseId: course,
    controlEventId: event,
    uploadedBy: owner,
  });
  await add('source_test_structure', {
    source_test_id: sample,
    topic_id: topic,
    question_type: 'single',
    question_count: 1,
  });
  await add('mock_tests', {
    control_event_id: event,
    source_test_id: sample,
    published_by: owner,
  });
  const lecture = { id: crypto.randomUUID(), storage_key: crypto.randomUUID() };
  await add('lecture_materials', {
    ...lecture,
    course_id: course,
    topic_id: topic,
    original_name: 'lecture.pdf',
    size_bytes: 10,
    page_count: 1,
    text_tokens: 10,
    content_sha256: Buffer.alloc(32),
    uploaded_by: owner,
  });
  const files = [
    lecture.storage_key,
    (
      await db.selectFrom('source_tests').select('storage_key').where('id', '=', sample).execute()
    )[0].storage_key,
  ];
  for (const f of files) await writeFile(join(dir, f), 'pdf');
  await add('generation_jobs', {
    course_id: course,
    type: 'lecture_test',
    lecture_material_id: lecture.id,
    question_count: 5,
    idempotency_key: Buffer.from(crypto.randomUUID().replaceAll('-', '').repeat(2), 'hex'),
    requested_by: owner,
    status: 'done',
  });
  const approved = { topicId: topic, status: /** @type {const} */ ('approved') };
  const q = await createQuestion(db, course, owner, approved);
  const q2 = await createQuestion(db, course, owner, { ...approved, sourceTestId: sample });
  await db.updateTable('questions').set({ replaces_question_id: q }).where('id', '=', q2).execute();
  await add('question_reports', {
    course_id: course,
    question_id: q,
    user_id: student,
    reason: 'other',
  });
  await add('review_states', {
    user_id: student,
    topic_id: topic,
    interval_days: 1,
    repetitions: 1,
    next_review: '2026-10-01',
    last_quality: 4,
    reviewed_on: '2026-09-30',
  });
  await add('mastery_confirmations', { user_id: student, topic_id: topic, confirmed_by: owner });
  const base = { userId: student, status: /** @type {const} */ ('finished') };
  const practice = await createAttempt(db, {
    ...base,
    mode: 'practice',
    courseId: course,
    questionIds: [q],
  });
  const mock = await createAttempt(db, {
    ...base,
    mode: 'mock_test',
    courseId: course,
    controlEventId: event,
    questionIds: [q2],
  });
  await add('attempt_events', {
    attempt_id: mock,
    client_event_id: crypto.randomUUID(),
    type: 'screenshot',
    occurred_at: new Date(),
  });
  for (const [attemptId, questionId] of [
    [practice, q],
    [mock, q2],
  ]) {
    const answer = await createAnswer(db, { attemptId, questionId });
    const option = await db
      .selectFrom('question_options')
      .select('id')
      .where('question_id', '=', questionId)
      .where('is_correct', '=', true)
      .executeTakeFirstOrThrow();
    await add('answer_options', {
      answer_id: answer,
      question_id: questionId,
      option_id: option.id,
    });
  }
  await add('audit_log', {
    actor_id: owner,
    action: 'delete',
    entity: 'course',
    entity_id: course,
  });
  return { course, topic, q, files };
}

/** daily_plan з питаннями заданих курсів: одна правильна відповідь на кожне. */
async function dailyPlan(/** @type {{ topic: string, q: string }[]} */ parts) {
  const id = await createAttempt(db, {
    userId: student,
    mode: 'daily_plan',
    questionIds: parts.map((p) => p.q),
    status: 'finished',
  });
  for (const p of parts) await createAnswer(db, { attemptId: id, questionId: p.q });
  const topics = parts.map((p) => ({ topicId: p.topic, correct: 1, total: 1, quality: 5 }));
  await db
    .updateTable('attempts')
    .set({
      result: JSON.stringify({ correctCount: parts.length, totalQuestions: parts.length, topics }),
    })
    .where('id', '=', id)
    .execute();
  return id;
}

describe('purge of deleted courses (BR-12)', () => {
  it('removes files and every row of a course deleted 30 days ago, keeps accounts and audit log', async () => {
    const { files } = await fullCourse();
    const filled = await rowCounts(db);
    const { course } = /** @type {any} */ (
      await db.selectFrom('courses').select('id as course').executeTakeFirst()
    );
    await deleteCourse(course, 31);
    expect((await readdir(dir)).sort()).toEqual([...files].sort());

    expect(await daily()).toMatchObject({ purgedCourses: 1 });

    expect(await readdir(dir)).toEqual([]);
    const left = await rowCounts(db);
    const kept = ['users', 'audit_log'];
    expect(Object.keys(left).filter((t) => left[t] > 0)).toEqual(expect.arrayContaining(kept));
    for (const [table, n] of Object.entries(left))
      expect(n, table).toBe(kept.includes(table) ? filled[table] : 0);
    // Перевірка повноти фікстури: порожніми до очищення були лише таблиці токенів.
    expect(
      Object.keys(filled)
        .filter((t) => filled[t] === 0)
        .sort(),
    ).toEqual(['email_verification_tokens', 'password_reset_tokens', 'refresh_tokens']);
    expect(await daily()).toMatchObject({ purgedCourses: 0 });
  });

  it('other courses are untouched; a mixed daily plan keeps only their questions and result', async () => {
    const gone = await fullCourse();
    const recent = await fullCourse();
    const live = await fullCourse();
    const mixed = await dailyPlan([gone, live]);
    const only = await dailyPlan([gone]);
    await deleteCourse(gone.course, 31);
    await deleteCourse(recent.course, 29);

    expect(await daily()).toMatchObject({ purgedCourses: 1 });

    const ids = (await db.selectFrom('courses').select('id').execute()).map((r) => r.id).sort();
    expect(ids).toEqual([recent.course, live.course].sort());
    expect((await readdir(dir)).sort()).toEqual([...recent.files, ...live.files].sort());
    const attempts = await db.selectFrom('attempts').select(['id', 'result']).execute();
    expect(attempts).toHaveLength(5); // по 2 спроби двох курсів і змішаний план
    expect(attempts.some((a) => a.id === only)).toBe(false);
    expect(attempts.find((a) => a.id === mixed)?.result).toEqual({
      correctCount: 1,
      totalQuestions: 1,
      topics: [{ topicId: live.topic, correct: 1, total: 1, quality: 5 }],
    });
    const questions = await db
      .selectFrom('attempt_questions')
      .select('question_id')
      .where('attempt_id', '=', mixed)
      .execute();
    expect(questions).toEqual([{ question_id: live.q }]);
    expect(await db.selectFrom('review_states').selectAll().execute()).toHaveLength(2);
  });

  it('works in batches and resumes after a storage failure; one bad course does not block others', async () => {
    const broken = await fullCourse();
    const big = await fullCourse();
    await sql`
      WITH a AS (
        INSERT INTO attempts (user_id, course_id, mode, status, started_at, deadline_at, finished_at, result)
        SELECT ${student}, ${big.course}, 'practice', 'finished', now(), now() + interval '1 hour', now(), '{}'
        FROM generate_series(1, 450) RETURNING id)
      INSERT INTO attempt_questions (attempt_id, question_id, position, option_order)
      SELECT id, ${big.q}, 1, '{1,2}' FROM a`.execute(db);
    await deleteCourse(broken.course, 40);
    await deleteCourse(big.course, 35);

    const failing = new LocalFileStorage(dir);
    const remove = failing.remove.bind(failing);
    failing.remove = async (key) => {
      if (key === broken.files[1]) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      return remove(key);
    };
    expect(await daily(failing)).toMatchObject({ purgedCourses: 1 });
    expect(await db.selectFrom('courses').select('id').execute()).toEqual([{ id: broken.course }]);

    expect(await daily()).toMatchObject({ purgedCourses: 1 });
    expect(await db.selectFrom('attempts').selectAll().execute()).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });
});
