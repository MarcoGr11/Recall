// BudgetGuard (табл. 2.11, SRS-NFR-COST-02): добовий ліміт і квота курсу за фактичною вартістю
// задач доби UTC і резервом найгіршої вартості незавершених задач (queued, processing, failed); перевірка —
// у транзакції під pg_advisory_xact_lock, що серіалізує одночасні постановки.
import { BudgetExceededError } from '../../errors/index.js';
import { utcDay } from './rules.js';

/** Резерв найгіршої вартості задачі: 3 виклики з max_tokens (ADR-001), USD. */
export const JOB_RESERVE_USD = 0.024;

const round4 = (/** @type {number} */ x) => Math.round(x * 1e4) / 1e4;

export class BudgetGuard {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IGenerationJobRepository} deps.generationJobRepository
   * @param {{ dailyUsd: number, courseDailyUsd: number }} deps.budget
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * Викликається всередині транзакції постановки. Сума вартості і резерву разом з jobs новими
   * задачами перевищує ліміт або квоту курсу → BudgetExceededError (429 до 00:00 UTC).
   * @param {string} courseId @param {number} jobs @param {Date} [now]
   */
  async assertWithinBudget(courseId, jobs, now = new Date()) {
    const repo = this.deps.generationJobRepository;
    await repo.lockBudget();
    const { start, next } = utcDay(now);
    const u = await repo.budgetUsage(courseId, start);
    const { dailyUsd, courseDailyUsd } = this.deps.budget;
    const reserve = (/** @type {number} */ active) => JOB_RESERVE_USD * (active + jobs);
    if (
      u.dailyCost + reserve(u.dailyActive) > dailyUsd ||
      u.courseCost + reserve(u.courseActive) > courseDailyUsd
    )
      throw new BudgetExceededError(
        Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000)),
      );
  }

  /** Стан бюджету для викладача (SRS-FUN-75). @param {string} courseId @param {Date} [now] */
  async status(courseId, now = new Date()) {
    const { start, next } = utcDay(now);
    const u = await this.deps.generationJobRepository.budgetUsage(courseId, start);
    return {
      dailyLimitUsd: this.deps.budget.dailyUsd,
      dailyUsedUsd: round4(u.dailyCost + JOB_RESERVE_USD * u.dailyActive),
      courseLimitUsd: this.deps.budget.courseDailyUsd,
      courseUsedUsd: round4(u.courseCost + JOB_RESERVE_USD * u.courseActive),
      resetsAt: next.toISOString(),
    };
  }
}
