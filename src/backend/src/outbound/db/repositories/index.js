// Pg*Repository (Outbound, табл. 2.11): реалізації портів репозиторіїв на Kysely, файл на репозиторій.
import { PgUserRepository } from './users.js';
import { PgRefreshTokenRepository } from './refreshTokens.js';
import { PgEmailTokenRepository } from './emailTokens.js';
import { PgAuditLogRepository } from './auditLog.js';
import { PgCourseRepository } from './courses.js';
import { PgCoursePurgeRepository } from './coursePurge.js';
import { PgAttemptRepository } from './attempts.js';
import { PgReviewStateRepository } from './reviewStates.js';
import { PgQuestionReadRepository } from './questionsRead.js';
import { PgQuestionWriteRepository } from './questionsWrite.js';
import { PgAntiCheatEventRepository } from './antiCheatEvents.js';
import { PgGenerationJobRepository } from './generationJobs.js';
import { PgMockTestRepository } from './mockTests.js';

export {
  PgAntiCheatEventRepository,
  PgAttemptRepository,
  PgAuditLogRepository,
  PgCoursePurgeRepository,
  PgCourseRepository,
  PgEmailTokenRepository,
  PgGenerationJobRepository,
  PgMockTestRepository,
  PgQuestionReadRepository,
  PgQuestionWriteRepository,
  PgRefreshTokenRepository,
  PgReviewStateRepository,
  PgUserRepository,
};

/** @param {import('../transactionManager.js').PgTransactionManager} tx */
export function createRepositories(tx) {
  return {
    userRepository: new PgUserRepository(tx),
    refreshTokenRepository: new PgRefreshTokenRepository(tx),
    emailTokenRepository: new PgEmailTokenRepository(tx),
    courseRepository: new PgCourseRepository(tx),
    coursePurgeRepository: new PgCoursePurgeRepository(tx),
    attemptRepository: new PgAttemptRepository(tx),
    reviewStateRepository: new PgReviewStateRepository(tx),
    questionReadRepository: new PgQuestionReadRepository(tx),
    questionWriteRepository: new PgQuestionWriteRepository(tx),
    antiCheatEventRepository: new PgAntiCheatEventRepository(tx),
    auditLogRepository: new PgAuditLogRepository(tx),
    generationJobRepository: new PgGenerationJobRepository(tx),
    mockTestRepository: new PgMockTestRepository(tx),
  };
}
