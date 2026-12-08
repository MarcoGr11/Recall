// Модуль scheduling (табл. 2.2): DailyPlanPrioritizer. SM2Scheduler і PlanAllocator —
// чисті функції core/domain/sm2.js і core/domain/planAllocator.js.
import { mastery } from '../../domain/mastery.js';
import { allocatePlan } from '../../domain/planAllocator.js';
import { isCourseCompleted, kyivToday } from '../courses/index.js';

/** Завантажує кандидатів і передає їх PlanAllocator (§2.8.2, SRS-FUN-20, SRS-FUN-21). */
export class DailyPlanPrioritizer {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('../../ports/index.js').IQuestionReadRepository} deps.questionReadRepository
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** GET /me/daily-plan: план без ідентифікаторів питань. @param {string} userId @param {Date} [now] */
  async getPlan(userId, now = new Date()) {
    const { date, state, reason, totalQuestions, topics } = await this.build(userId, now);
    return {
      date,
      state,
      ...(reason && { reason }),
      totalQuestions,
      topics: topics.map(({ questionIds, ...t }) => t),
    };
  }

  /**
   * План на дату now за Europe/Kyiv (§2.8.2 кроки 1–9); questionIds — питання для старту
   * спроби daily_plan, позиції варіантів — у positions.
   * @param {string} userId @param {Date} now
   * @returns {Promise<{ date: string, state: 'ready' | 'completed' | 'empty',
   *   reason?: 'no-courses' | 'no-questions' | 'all-done', totalQuestions: number,
   *   topics: import('../../domain/planAllocator.js').PlannedTopic[],
   *   positions: Map<string, number[]> }>}
   */
  async build(userId, now) {
    const { courseRepository, attemptRepository, questionReadRepository } = this.deps;
    const date = kyivToday(now);
    const positions = new Map();
    const empty = { date, totalQuestions: 0, topics: [], positions };
    if (!(await courseRepository.hasStudentCourse(userId)))
      return { ...empty, state: 'empty', reason: 'no-courses' };
    const last = await attemptRepository.findLastPlan(userId);
    if (last && kyivToday(last.started_at) === date) return { ...empty, state: 'completed' };

    const [rows, questions] = await Promise.all([
      attemptRepository.listStudentTopics(userId),
      questionReadRepository.listForPlan({
        userId,
        today: date,
        excludeAttemptId: last?.id ?? null,
      }),
    ]);
    /** @type {Map<string, string[]>} */
    const available = new Map();
    for (const q of questions) {
      available.set(q.topic_id, [...(available.get(q.topic_id) ?? []), q.id]);
      positions.set(q.id, q.positions);
    }
    const plan = allocatePlan({
      today: date,
      topics: rows.map((r) => ({
        topicId: r.topic_id,
        courseId: r.course_id,
        topicTitle: r.topic_title,
        position: r.position,
        courseCreatedAt: r.course_created_at.toISOString(),
        courseCompleted: isCourseCompleted(
          { eventCount: r.event_count, lastEventDate: r.last_event_date },
          date,
        ),
        nextReview: r.next_review,
        mastery: mastery(r.recent),
        eventDates: r.event_dates,
        available: available.get(r.topic_id) ?? [],
      })),
    });
    return { date, ...plan, positions };
  }
}
