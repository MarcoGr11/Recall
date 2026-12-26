// Тестовий застосунок: справжній HTTP-конвеєр з підробками сервісів Core (без PostgreSQL і Redis).
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/inbound/http/app.js';
import { createTokenVerifier } from '../../src/inbound/http/middleware/jwtAuth.js';
import { createRateLimiters } from '../../src/inbound/http/middleware/rateLimiters.js';
import { createLogger } from '../../src/config/logger.js';

export const TEST_ENV = Object.freeze({
  JWT_SECRET: 'test-secret-test-secret-test-secret-0001',
  JWT_KID: 'k1',
  JWT_ISSUER: 'recall',
  JWT_AUDIENCE: 'recall-mobile',
});

export const USER_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a91';
export const SESSION_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a93';
export const COURSE_ID = '0190f3a2-7c1e-7d4a-9b2f-3c5d6e7f8a92';

/** @param {Record<string, unknown>} [claims] @param {jwt.SignOptions} [options] */
export const signToken = (claims = {}, options = {}) =>
  jwt.sign({ sub: USER_ID, sid: SESSION_ID, ...claims }, TEST_ENV.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: TEST_ENV.JWT_ISSUER,
    audience: TEST_ENV.JWT_AUDIENCE,
    keyid: TEST_ENV.JWT_KID,
    ...options,
  });

/**
 * @param {{ role?: string | null, terms?: () => Promise<void>, health?: object,
 *   minAppVersion?: string, routes?: any[], authService?: Record<string, Function>,
 *   roleInCourse?: (userId: string, courseId: string) => Promise<string | null>,
 *   courseService?: Record<string, Function>, invitationService?: Record<string, Function>,
 *   moderationService?: Record<string, Function>, attemptService?: Record<string, Function>,
 *   generationJobService?: Record<string, Function>, budgetGuard?: Record<string, Function>,
 *   testDeliveryService?: Record<string, Function>, masteryService?: Record<string, Function>,
 *   mockTestService?: Record<string, Function>, privacyService?: Record<string, Function>,
 *   antiCheatEventService?: Record<string, Function>, dailyPlanPrioritizer?: Record<string, Function>,
 *   limiters?: import('../../src/inbound/http/middleware/rateLimiters.js').RateLimiters,
 *   logger?: import('pino').Logger }} [options]
 */
export async function createTestApp({
  role = 'owner',
  terms,
  authService,
  roleInCourse,
  courseService,
  invitationService,
  moderationService,
  generationJobService,
  budgetGuard,
  attemptService,
  testDeliveryService,
  mockTestService,
  privacyService,
  masteryService,
  antiCheatEventService,
  dailyPlanPrioritizer,
  limiters,
  health,
  minAppVersion = '1.0.0',
  routes,
  logger = createLogger({ name: 'test', level: 'silent' }),
} = {}) {
  const core = /** @type {any} */ ({
    identity: {
      authService: {
        assertSessionActive: async () => {},
        assertTermsAccepted: terms ?? (async () => {}),
        getProfile: async () => ({
          id: USER_ID,
          email: 'user@chnu.edu.ua',
          displayName: 'Користувач',
          emailVerified: true,
          termsVersion: '2026-11',
          termsAcceptedAt: '2026-11-24T09:15:00.000Z',
          currentTermsVersion: '2026-11',
          createdAt: '2026-11-24T09:15:00.000Z',
        }),
        ...authService,
      },
    },
    courses: {
      accessPolicyService: { roleInCourse: roleInCourse ?? (async () => role) },
      courseService,
      invitationService,
    },
    generation: { moderationService, generationJobService, budgetGuard },
    testing: { attemptService, testDeliveryService, mockTestService },
    scheduling: { dailyPlanPrioritizer },
    privacy: { privacyService },
    platform: { healthService: { check: async () => health ?? { db: 'up', queue: 'up' } } },
    monitoring: { progressPublisher: { emit() {} }, masteryService, antiCheatEventService },
  });
  return createApp({
    core,
    logger,
    verifyToken: createTokenVerifier(/** @type {any} */ (TEST_ENV)),
    limiters: limiters ?? createRateLimiters(null),
    minAppVersion,
    trustProxy: ['127.0.0.1', '::1'], // supertest — у ролі Reverse Proxy
    routes,
  });
}
