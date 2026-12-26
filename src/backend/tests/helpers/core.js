// Тестовий Composition Root: createCore з підробками портів (без PostgreSQL, Redis, мережі).
import { createCore } from '../../src/composition/createCore.js';
import { StubLlmClient } from '../../src/outbound/llm/stubLlmClient.js';
import { RedisSessionRevocations } from '../../src/outbound/session/redisSessionRevocations.js';

/** @returns {import('../../src/core/ports/index.js').Adapters} */
export function fakeAdapters(/** @type {Record<string, unknown>} */ overrides = {}) {
  const repo = {};
  return /** @type {any} */ ({
    transactionManager: { run: async (/** @type {() => any} */ fn) => fn(), ping: async () => {} },
    jobQueue: { enqueue: async () => {}, isFailed: async () => false, ping: async () => {} },
    logger: { warn() {}, error() {} },
    mailSender: {
      sent: /** @type {any[]} */ ([]),
      async send(/** @type {any} */ m) {
        this.sent.push(m);
      },
    },
    fileStorage: {
      save: async () => ({ key: 'k', sha256: Buffer.alloc(32) }),
      remove: async () => {},
      resolve: (/** @type {string} */ k) => k,
    },
    pdfTextExtractor: { extract: async () => ({ pageCount: 0, text: '' }) },
    idempotencyStore: {
      begin: async () => ({ state: 'new' }),
      complete: async () => {},
      release: async () => {},
    },
    sessionRevocations: new RedisSessionRevocations(null, { warn() {}, error() {} }),
    llmClient: new StubLlmClient(),
    userRepository: repo,
    refreshTokenRepository: repo,
    emailTokenRepository: repo,
    courseRepository: repo,
    coursePurgeRepository: { listDeletedBefore: async () => [] },
    attemptRepository: repo,
    reviewStateRepository: repo,
    questionReadRepository: repo,
    questionWriteRepository: repo,
    antiCheatEventRepository: repo,
    auditLogRepository: repo,
    generationJobRepository: repo,
    ...overrides,
  });
}

export const TEST_CORE_CONFIG = Object.freeze({
  allowedEmailDomains: ['chnu.edu.ua'],
  budget: { dailyUsd: 2, courseDailyUsd: 0.5 },
});

export const createTestCore = (/** @type {Record<string, unknown>} */ overrides = {}) =>
  createCore(fakeAdapters(overrides), TEST_CORE_CONFIG);
