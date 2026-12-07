// Модуль scheduling (табл. 2.2): DailyPlanPrioritizer. SM2Scheduler і PlanAllocator —
// чисті функції core/domain/sm2.js і core/domain/planAllocator.js.

/** Завантажує кандидатів і передає їх PlanAllocator (§2.8.2, SRS-FUN-20). */
export class DailyPlanPrioritizer {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IReviewStateRepository} deps.reviewStateRepository
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').IQuestionReadRepository} deps.questionReadRepository
   */
  constructor(deps) {
    this.deps = deps;
  }
}
