// GenerationJobService (табл. 2.11): постановка задачі генерації за лекцією (SRS-FUN-22) і
// задач-партій за зразком тесту (SRS-FUN-31, SRS-FUN-32) з
// ключем клієнта Idempotency-Key і серверним idempotency_key (SRS-NFR-REL-02); стан і перелік
// задач (SRS-FUN-52, SRS-FUN-73); обробка задачі worker-процесом за алгоритмом §2.8.3
// (SRS-FUN-24…27, SRS-NFR-ASYNC-03, SRS-NFR-COST-01, SRS-NFR-COST-02); узгодження PostgreSQL і
// Redis (ADR-001, Consequences).
import { createHash } from 'node:crypto';
import { jaccard, VARIANT_THRESHOLD } from '../../domain/jaccard.js';
import { DomainError, LlmError } from '../../errors/index.js';
import {
  BATCH_SIZE,
  buildLectureTestRequest,
  buildMockQuestionsRequest,
  callCost,
  estimateTokens,
  MAX_REQUEST_TOKENS,
  parseLectureTest,
  parseMockQuestions,
  pickStems,
  PREVIOUS_STEMS_TOKENS,
  SYS_TOKENS,
} from './prompt.js';
import { toGenerationJob, utcDay } from './rules.js';

/** @typedef {import('../../ports/index.js').GenerationJobRow} GenerationJobRow */
/** @typedef {import('../../ports/index.js').GenerationWorkRow} GenerationWorkRow */
/**
 * Результат обробки для GenerationJobHandler: retry — повторити через delayMs (крок 11),
 * dead — UnrecoverableError (крок 12), skipped — повторна доставка (крок 1).
 * @typedef {{ outcome: 'done' | 'skipped' } | { outcome: 'retry', reason: string, delayMs: number }
 *   | { outcome: 'dead', reason: string }} ProcessResult
 */

export const MAX_ATTEMPTS = 3;
/** Записи queued, старші за 1 хв, повторно ставляться в чергу (ADR-001). */
export const RECONCILE_AFTER_MS = 60_000;
/** Записи processing і failed звіряються з чергою через 3 тайм-аути виклику LLM (BR-19). */
export const STALLED_AFTER_MS = 3 * 60_000;

const sha256 = (/** @type {string} */ s) => createHash('sha256').update(s).digest();

/** Ключ клієнта не залежить від порядку полів тіла. @param {Record<string, unknown>} o */
const canonical = (o) =>
  JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))));

/** Redis недоступний → 503 з Retry-After (EF-02C). @template T @param {() => Promise<T>} fn */
const redis = async (fn) => {
  try {
    return await fn();
  } catch {
    throw new DomainError('service-unavailable', { retryAfter: 2 });
  }
};

export class GenerationJobService {
  /**
   * @param {object} deps
   * @param {import('./budgetGuard.js').BudgetGuard} deps.budgetGuard
   * @param {import('../../ports/index.js').IGenerationJobRepository} deps.generationJobRepository
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').IQuestionWriteRepository} deps.questionWriteRepository
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').IJobQueue} deps.jobQueue
   * @param {import('../../ports/index.js').IIdempotencyStore} [deps.idempotencyStore]
   * @param {import('../../ports/index.js').IFileStorage} deps.fileStorage
   * @param {import('../../ports/index.js').IPdfTextExtractor} deps.pdfTextExtractor
   * @param {import('../../ports/index.js').ILlmClient} [deps.llmClient]
   * @param {import('../../ports/index.js').ILogger} deps.logger
   * @param {{ dailyUsd: number, courseDailyUsd: number }} deps.budget
   * @param {{ maxTokens: number, baseDelayMs: number }} deps.generation
   */
  constructor(deps) {
    this.deps = deps;
  }

  // ---------- Backend API ----------

  /**
   * Постановка задачі (UC-02, крок 1). Повтор з тим самим Idempotency-Key і тілом → та сама
   * задача; інше тіло → 422; запит ще виконується → 409. Запис queued фіксується до постановки
   * в чергу; ключ клієнта — до постановки, тому повтор після 503 не створює другої задачі.
   * @param {string} userId @param {string} courseId
   * @param {{ type: 'lecture_test' | 'mock_questions', lectureMaterialId?: string,
   *   sourceTestId?: string, questionCount?: number, regenerate?: boolean }} input
   * @param {{ idempotencyKey: string, requestId?: string }} meta
   * @returns {Promise<ReturnType<typeof toGenerationJob>[]>} усі задачі запиту: одна або партії
   */
  async create(userId, courseId, input, { idempotencyKey, requestId }) {
    const store = /** @type {import('../../ports/index.js').IIdempotencyStore} */ (
      this.deps.idempotencyStore
    );
    const key = `${userId}:${idempotencyKey}`;
    const hash = sha256(canonical({ courseId, ...input })).toString('hex');
    const state = await redis(() => store.begin(key, hash));
    if (state.state === 'mismatch') throw new DomainError('idempotency-key-mismatch');
    if (state.state === 'in-progress') throw new DomainError('idempotency-key-in-progress');
    if (state.state === 'done')
      return (await this.deps.generationJobRepository.findMany(courseId, state.result)).map(
        toGenerationJob,
      );

    /** @type {GenerationJobRow[]} */
    let jobs;
    try {
      jobs = await this.deps.transactionManager.run(() =>
        input.type === 'lecture_test'
          ? this.#insertLectureJob(userId, courseId, /** @type {any} */ (input)).then((j) => [j])
          : this.#insertMockJobs(userId, courseId, /** @type {any} */ (input)),
      );
      await redis(() =>
        store.complete(
          key,
          hash,
          jobs.map((j) => j.id),
        ),
      );
    } catch (err) {
      await store.release(key).catch(() => {});
      throw err;
    }
    for (const job of jobs) if (job.status === 'queued') await this.#enqueue(job, requestId);
    return jobs.map(toGenerationJob);
  }

  /** @param {string} courseId @param {string} jobId (SRS-FUN-52) */
  async get(courseId, jobId) {
    const job = await this.deps.generationJobRepository.find(courseId, jobId);
    if (!job) throw new DomainError('not-found');
    return toGenerationJob(job);
  }

  /**
   * SRS-FUN-73.
   * @param {string} courseId
   * @param {{ status?: import('../../ports/index.js').GenerationJobStatus }} filter
   * @param {import('../../ports/index.js').PageRequest} page
   */
  async list(courseId, filter, page) {
    const r = await this.deps.generationJobRepository.list(courseId, filter, page);
    return {
      items: r.items.map(toGenerationJob),
      page: page.page,
      limit: page.limit,
      total: r.total,
    };
  }

  /**
   * Адресат події завершення (SRS-FUN-30): задача за jobId BullMQ (idempotency_key у hex).
   * @param {string} queueJobId
   */
  async findFinished(queueJobId) {
    if (!/^[0-9a-f]{64}$/.test(queueJobId)) return null;
    const job = await this.deps.generationJobRepository.findByKey(Buffer.from(queueJobId, 'hex'));
    return job && (job.status === 'done' || job.status === 'dead')
      ? { requestedBy: job.requested_by, job: toGenerationJob(job) }
      : null;
  }

  // ---------- Generation Worker ----------

  /**
   * Щохвилинне узгодження незавершених записів з чергою (ADR-001, BR-19): черга вичерпала спроби,
   * а стан не збережено (аварійне завершення worker, збій PostgreSQL) → dead `worker-lost`, резерв
   * бюджету звільняється; інакше — постановка з тим самим jobId, що відновлює втрачену задачу і
   * нічого не змінює для наявної.
   * @returns {Promise<{ requeued: number, dead: string[] }>} dead — jobId для події автору
   */
  async reconcile(now = new Date()) {
    const { generationJobRepository: repo, jobQueue } = this.deps;
    const rows = await repo.listStale(
      new Date(now.getTime() - RECONCILE_AFTER_MS),
      new Date(now.getTime() - STALLED_AFTER_MS),
      100,
    );
    const dead = [];
    let requeued = 0;
    for (const r of rows) {
      const jobId = r.idempotency_key.toString('hex');
      if (await jobQueue.isFailed(jobId)) {
        if (await repo.killUnfinished(r.id, 'worker-lost')) dead.push(jobId);
      } else {
        await jobQueue.enqueue('generation', { generationJobId: r.id }, { jobId });
        requeued += 1;
      }
    }
    return { requeued, dead };
  }

  /**
   * Видалення курсу (SRS-FUN-66): задачі в черзі → dead `course-deleted` у транзакції видалення.
   * @param {string} courseId
   */
  cancelForCourse(courseId) {
    return this.deps.generationJobRepository.killQueuedForCourse(courseId, 'course-deleted');
  }

  /**
   * Алгоритм §2.8.3 для задач lecture_test і mock_questions.
   * @param {{ generationJobId: string, attemptsMade: number }} job
   * @returns {Promise<ProcessResult>}
   */
  async process({ generationJobId, attemptsMade }) {
    const repo = this.deps.generationJobRepository;
    /** @type {string | null} */ let gone = null;
    // Кроки 1–2: повторна доставка завершеної задачі підтверджується без обробки; курс
    // видалено або тема матеріалу архівна → dead без виклику Claude API (BR-11).
    const g = await this.deps.transactionManager.run(async () => {
      const row = await repo.lockForProcessing(generationJobId);
      if (!row || row.status === 'done' || row.status === 'dead') return null;
      gone = row.course_deleted_at
        ? 'course-deleted'
        : row.topic_archived_at
          ? 'topic-archived'
          : null;
      if (gone) {
        await repo.update(row.id, { status: 'dead', error: gone, finished: true });
        return null;
      }
      const attempts = Math.min(attemptsMade + 1, MAX_ATTEMPTS);
      await repo.update(row.id, { status: 'processing', attemptsMade: attempts, started: true });
      return { ...row, attempts_made: attempts };
    });
    if (gone) return { outcome: 'dead', reason: gone };
    if (!g) return { outcome: 'skipped' };
    try {
      return await this.#run(g);
    } catch (err) {
      // Помилка PostgreSQL на будь-якому кроці — повторювана (db-unavailable).
      this.deps.logger.warn({ err, generationJobId }, 'generation step failed');
      return this.#retry(g, 'db-unavailable');
    }
  }

  // ---------- внутрішні кроки ----------

  /**
   * Матеріал курсу, номер генерації, серверний ключ і бюджет — під pg_advisory_xact_lock.
   * @param {string} userId @param {string} courseId
   * @param {{ lectureMaterialId: string, questionCount: number, regenerate: boolean }} input
   * @returns {Promise<GenerationJobRow>}
   */
  async #insertLectureJob(userId, courseId, { lectureMaterialId, questionCount, regenerate }) {
    const repo = this.deps.generationJobRepository;
    await repo.lockBudget();
    const m = await this.deps.courseRepository.findLectureMaterial(courseId, lectureMaterialId);
    if (!m) throw new DomainError('not-found');
    if (m.topic_archived_at)
      throw new DomainError('invalid-reference', {
        errors: [{ pointer: '/lectureMaterialId', detail: 'Тема матеріалу архівна' }],
      });
    // generation_no + 1: явний regenerate, стан dead або всі чернетки відхилено (рішення 11.12.2026).
    const latest = await repo.latestForMaterial(m.id);
    const generationNo = !latest
      ? 1
      : regenerate ||
          latest.status === 'dead' ||
          (latest.status === 'done' && latest.live_questions === 0)
        ? latest.generation_no + 1
        : latest.generation_no;
    const idempotencyKey = sha256(
      JSON.stringify(['lecture_test', m.id, m.content_sha256.toString('hex'), generationNo, null]),
    );
    const existing = await repo.findByKey(idempotencyKey);
    if (existing) return existing;
    await this.deps.budgetGuard.assertWithinBudget(courseId, 1);
    const job = await repo.insert({
      courseId,
      type: 'lecture_test',
      lectureMaterialId: m.id,
      generationNo,
      questionCount,
      idempotencyKey,
      requestedBy: userId,
    });
    return job ?? /** @type {GenerationJobRow} */ (await repo.findByKey(idempotencyKey));
  }

  /**
   * ⌈N / 5⌉ задач-партій за зразком (§2.8.3, постановка): правило generation_no — на рівні
   * зразка (рішення 11.12.2026); наявні задачі покоління повертаються, BudgetGuard резервує
   * лише нові партії і разом: бракує бюджету на всі — жодної задачі (429).
   * @param {string} userId @param {string} courseId
   * @param {{ sourceTestId: string, regenerate: boolean }} input
   * @returns {Promise<GenerationJobRow[]>}
   */
  async #insertMockJobs(userId, courseId, { sourceTestId, regenerate }) {
    const repo = this.deps.generationJobRepository;
    await repo.lockBudget();
    const st = await this.deps.courseRepository.findSourceTest(courseId, sourceTestId);
    if (!st) throw new DomainError('not-found');
    const latest = await repo.latestForSourceTest(st.id);
    const generationNo = !latest
      ? 1
      : regenerate || (latest.all_final && latest.live_questions === 0)
        ? latest.generation_no + 1
        : latest.generation_no;
    const total = st.structure.reduce((n, x) => n + x.question_count, 0);
    const keys = Array.from({ length: Math.ceil(total / BATCH_SIZE) }, (_, i) =>
      sha256(
        JSON.stringify([
          'mock_questions',
          st.id,
          st.content_sha256.toString('hex'),
          generationNo,
          i + 1,
        ]),
      ),
    );
    const existing = await Promise.all(keys.map((k) => repo.findByKey(k)));
    const missing = existing.filter((j) => !j).length;
    if (missing) await this.deps.budgetGuard.assertWithinBudget(courseId, missing);
    const jobs = [];
    for (const [i, idempotencyKey] of keys.entries())
      jobs.push(
        existing[i] ??
          (await repo.insert({
            courseId,
            type: 'mock_questions',
            sourceTestId: st.id,
            generationNo,
            batchNo: i + 1,
            idempotencyKey,
            requestedBy: userId,
          })) ??
          /** @type {GenerationJobRow} */ (await repo.findByKey(idempotencyKey)),
      );
    return jobs;
  }

  /** @param {GenerationJobRow} job @param {string} [requestId] */
  #enqueue(job, requestId) {
    return redis(() =>
      this.deps.jobQueue.enqueue(
        'generation',
        { generationJobId: job.id },
        { jobId: job.idempotency_key.toString('hex'), requestId },
      ),
    );
  }

  /** Кроки 3–10. @param {GenerationWorkRow} g @returns {Promise<ProcessResult>} */
  async #run(g) {
    const repo = this.deps.generationJobRepository;
    const { maxTokens } = this.deps.generation;
    const mock = g.type === 'mock_questions';
    const st = mock
      ? await this.deps.courseRepository.findSourceTest(
          g.course_id,
          /** @type {string} */ (g.source_test_id),
        )
      : undefined;
    if (mock && !st) return this.#dead(g, 'source-empty');
    const structure = (st?.structure ?? []).map((x) => ({
      topicId: x.topic_id,
      title: x.title,
      type: x.question_type,
      questionCount: x.question_count,
    }));
    const total = (st?.structure ?? []).reduce((n, x) => n + x.question_count, 0);

    // Крок 3: фактичні витрати доби і курсу + оцінка виклику.
    const previous =
      g.generation_no > 1 && !mock
        ? await repo.previousStems(/** @type {string} */ (g.lecture_material_id), g.generation_no)
        : [];
    const stems = pickStems(
      previous,
      Math.min(PREVIOUS_STEMS_TOKENS, MAX_REQUEST_TOKENS - SYS_TOKENS - g.text_tokens),
    );
    const tokensIn = g.text_tokens + SYS_TOKENS + estimateTokens(stems.join('\n'));
    const u = await repo.budgetUsage(g.course_id, utcDay(new Date()).start);
    const est = callCost(tokensIn, maxTokens);
    const { dailyUsd, courseDailyUsd } = this.deps.budget;
    if (u.dailyCost + est > dailyUsd || u.courseCost + est > courseDailyUsd)
      return this.#dead(g, 'budget-exceeded');

    // Крок 4: текст джерела з File Storage; файл відсутній або без тексту → source-empty, збій
    // читання чи розбору (EMFILE, тайм-аут потоку) — повторювана помилка (BR-21).
    let text;
    try {
      const path = this.deps.fileStorage.resolve(g.storage_key);
      text = (await this.deps.pdfTextExtractor.extract(path)).text.trim();
    } catch (err) {
      if (/** @type {any} */ (err)?.code !== 'ENOENT') {
        this.deps.logger.warn({ err, generationJobId: g.id }, 'source text extraction failed');
        return this.#retry(g, 'source-unavailable');
      }
    }
    if (!text) return this.#dead(g, 'source-empty');

    // Кроки 5–7: виклик LLM і класифікація помилки.
    const llm = /** @type {import('../../ports/index.js').ILlmClient} */ (this.deps.llmClient);
    let resp;
    try {
      resp = await llm.generate(
        mock
          ? buildMockQuestionsRequest({
              text,
              batchNo: /** @type {number} */ (g.batch_no),
              total,
              structure,
              maxTokens,
            })
          : buildLectureTestRequest({
              text,
              questionCount: /** @type {number} */ (g.question_count),
              previousStems: stems,
              maxTokens,
            }),
      );
    } catch (err) {
      const e = err instanceof LlmError ? err : new LlmError('unavailable', { cause: err });
      if (e.kind === 'rejected') {
        if (e.status === 401 || e.status === 403)
          this.deps.logger.error(
            { status: e.status, generationJobId: g.id },
            'Claude API key rejected',
          );
        return this.#dead(g, 'llm-rejected');
      }
      if (e.kind === 'rate-limited')
        return this.#retry(g, 'rate-limited', Math.max(this.#backoff(g), e.retryAfterMs ?? 0));
      return this.#retry(g, e.kind === 'timeout' ? 'llm-timeout' : 'llm-unavailable');
    }

    // Крок 8: облік кожного виклику, у тому числі з невалідним результатом.
    await repo.addUsage(g.id, {
      model: resp.model,
      tokensIn: resp.usage.inputTokens,
      tokensOut: resp.usage.outputTokens,
      costUsd: callCost(resp.usage.inputTokens, resp.usage.outputTokens),
    });

    // Крок 9: обрізана або порожня відповідь, JSON-схема.
    if (resp.stopReason === 'max_tokens' || !resp.content.trim())
      return this.#retry(g, 'empty-or-truncated');
    let items;
    if (mock) {
      const size = Math.min(BATCH_SIZE, total - BATCH_SIZE * (Number(g.batch_no) - 1));
      const parsed = parseMockQuestions(resp.content, structure, Math.max(1, size));
      if (!parsed) return this.#retry(g, 'invalid-json');
      // Крок 10: JaccardFilter — формулювання зразка не зберігаються і не логуються (SRS-FUN-11).
      items = parsed.variants.filter((v) => {
        const j = Math.max(...parsed.sourceQuestions.map((sq) => jaccard(v.stem, sq)));
        if (j <= VARIANT_THRESHOLD) return true;
        this.deps.logger.warn(
          { generationJobId: g.id, sourceIndex: v.sourceIndex, jaccard: Number(j.toFixed(3)) },
          'mock variant rejected as too similar to the source test',
        );
        return false;
      });
      if (!items.length) return this.#retry(g, 'all-variants-similar');
    } else {
      items = parseLectureTest(resp.content, /** @type {number} */ (g.question_count));
      if (!items) return this.#retry(g, 'invalid-json');
    }

    // Крок 10: чернетки і стан done в одній транзакції.
    await this.deps.transactionManager.run(async () => {
      await this.deps.questionWriteRepository.insertDrafts({
        courseId: g.course_id,
        topicId: g.topic_id,
        jobId: g.id,
        ...(mock && { sourceTestId: /** @type {string} */ (g.source_test_id) }),
        items,
      });
      await repo.update(g.id, {
        status: 'done',
        error: null,
        draftsCount: items.length,
        finished: true,
      });
    });
    return { outcome: 'done' };
  }

  /** BaseDelay × 2^(attempts_made − 1). @param {GenerationWorkRow} g */
  #backoff(g) {
    return this.deps.generation.baseDelayMs * 2 ** (g.attempts_made - 1);
  }

  /**
   * Крок 11: повторювана помилка; після MaxAttempts — крок 12.
   * @param {GenerationWorkRow} g @param {string} reason @param {number} [delayMs]
   * @returns {Promise<ProcessResult>}
   */
  async #retry(g, reason, delayMs = this.#backoff(g)) {
    if (g.attempts_made >= MAX_ATTEMPTS) return this.#dead(g, reason);
    await this.deps.generationJobRepository
      .update(g.id, { status: 'failed', error: reason })
      .catch(() => {}); // PostgreSQL недоступний: стан оновить наступна спроба
    return { outcome: 'retry', reason, delayMs };
  }

  /** Крок 12. @param {GenerationWorkRow} g @param {string} reason @returns {Promise<ProcessResult>} */
  async #dead(g, reason) {
    await this.deps.generationJobRepository
      .update(g.id, { status: 'dead', error: reason, finished: true })
      .catch((err) =>
        this.deps.logger.warn({ err, generationJobId: g.id }, 'dead state not saved'),
      );
    return { outcome: 'dead', reason };
  }
}
