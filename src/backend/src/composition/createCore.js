// Фабрика сервісів Core (Composition Root, §2.1.2): спільна для api.js і worker.js.
// Впровадження залежностей через конструктор, без DI-контейнера.
import {
  AccessPolicyService,
  ContentAuditLog,
  CourseService,
  InvitationService,
} from '../core/modules/courses/index.js';
import {
  BudgetGuard,
  GenerationJobService,
  ModerationService,
} from '../core/modules/generation/index.js';
import { AuthService } from '../core/modules/identity/index.js';
import {
  AntiCheatEventService,
  MasteryService,
  ProgressPublisher,
} from '../core/modules/monitoring/index.js';
import { HealthService } from '../core/modules/platform/index.js';
import { PrivacyService } from '../core/modules/privacy/index.js';
import { DailyPlanPrioritizer } from '../core/modules/scheduling/index.js';
import {
  AttemptService,
  MockTestService,
  TestDeliveryService,
} from '../core/modules/testing/index.js';

/** max_tokens виклику (LLM_MAX_TOKENS) і BaseDelay 5 с (SRS-NFR-ASYNC-03). */
export const GENERATION_DEFAULTS = Object.freeze({ maxTokens: 8000, baseDelayMs: 5000 });

/**
 * @param {import('../core/ports/index.js').Adapters} a
 * @param {{ allowedEmailDomains: string[], publicBaseUrl?: string,
 *   budget: { dailyUsd: number, courseDailyUsd: number },
 *   generation?: { maxTokens: number, baseDelayMs: number } }} config
 */
export function createCore(a, config) {
  const progressPublisher = new ProgressPublisher();
  const contentAuditLog = new ContentAuditLog(a);
  const budgetGuard = new BudgetGuard({ ...a, budget: config.budget });
  const attemptService = new AttemptService({ ...a, progressPublisher });
  const dailyPlanPrioritizer = new DailyPlanPrioritizer(a);
  const testDeliveryService = new TestDeliveryService({
    ...a,
    progressPublisher,
    attemptService,
    dailyPlanPrioritizer,
  });
  const generationJobService = new GenerationJobService({
    ...a,
    budgetGuard,
    budget: config.budget,
    generation: config.generation ?? GENERATION_DEFAULTS,
  });
  const authService = new AuthService({
    ...a,
    allowedEmailDomains: config.allowedEmailDomains,
    publicBaseUrl: config.publicBaseUrl,
  });

  return {
    identity: { authService },
    courses: {
      accessPolicyService: new AccessPolicyService(a),
      contentAuditLog,
      courseService: new CourseService({
        ...a,
        contentAuditLog,
        reauthenticate: (userId, password) => authService.reauthenticate(userId, password),
        expireAttempts: (f) => attemptService.expireForCourse(f),
        cancelGeneration: (courseId) => generationJobService.cancelForCourse(courseId),
      }),
      invitationService: new InvitationService({ ...a, contentAuditLog }),
    },
    generation: {
      budgetGuard,
      generationJobService,
      moderationService: new ModerationService({ ...a, contentAuditLog }),
    },
    testing: {
      testDeliveryService,
      attemptService,
      mockTestService: new MockTestService({ ...a, contentAuditLog, testDeliveryService }),
    },
    scheduling: { dailyPlanPrioritizer },
    monitoring: {
      progressPublisher,
      masteryService: new MasteryService({ ...a, contentAuditLog }),
      antiCheatEventService: new AntiCheatEventService({ ...a, progressPublisher }),
    },
    privacy: {
      privacyService: new PrivacyService({
        ...a,
        reauthenticate: (userId, password) => authService.reauthenticate(userId, password),
        revokeAccess: (userId) => authService.revokeAccess(userId),
        expireAttempts: (userId) => attemptService.expireForCourse({ userId }),
      }),
    },
    platform: { healthService: new HealthService(a) },
  };
}

/** @typedef {ReturnType<typeof createCore>} Core */
