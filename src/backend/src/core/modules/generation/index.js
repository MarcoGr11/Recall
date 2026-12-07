// Модуль generation (табл. 2.2): GenerationJobService, BudgetGuard, ModerationService.
import { NotImplementedError } from '../../errors/index.js';

/** Резерв найгіршої вартості задачі в станах queued і processing, USD (ADR-001). */
export const JOB_RESERVE_USD = 0.024;

/** Добовий ліміт вартості і квота курсу (SRS-NFR-COST-02). */
export class BudgetGuard {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IGenerationJobRepository} deps.generationJobRepository
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {{ dailyUsd: number, courseDailyUsd: number }} deps.budget
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * Перевірка глобального добового ліміту і квоти курсу з резервом задач у черзі під
   * pg_advisory_xact_lock → BudgetExceededError.
   * @param {string} _courseId
   * @param {number} _jobs кількість задач, що ставляться в чергу
   * @returns {Promise<void>}
   */
  async assertWithinBudget(_courseId, _jobs) {
    throw new NotImplementedError('BudgetGuard.assertWithinBudget');
  }
}

/** Запис GenerationJob (queued) і постановка в чергу з jobId := idempotency_key (SRS-FUN-22). */
export class GenerationJobService {
  /**
   * @param {object} deps
   * @param {BudgetGuard} deps.budgetGuard
   * @param {import('../../ports/index.js').IGenerationJobRepository} deps.generationJobRepository
   * @param {import('../../ports/index.js').IJobQueue} deps.jobQueue
   */
  constructor(deps) {
    this.deps = deps;
  }
}

/** Модерація чернеток, ручне створення та імпорт питань (SRS-FUN-28, SRS-FUN-56…57). */
export class ModerationService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IQuestionWriteRepository} deps.questionWriteRepository
   * @param {import('../courses/index.js').ContentAuditLog} deps.contentAuditLog
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   */
  constructor(deps) {
    this.deps = deps;
  }
}
