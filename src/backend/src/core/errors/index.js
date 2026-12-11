// Каталог типів доменних помилок (табл. 2.15, docs/api/openapi.yaml). Core не знає HTTP-кодів:
// відображення типу в код і формат RFC 9457 виконує ErrorHandler (inbound/http).

export const PROBLEM_TYPES = /** @type {const} */ ([
  'validation-error',
  'invalid-token',
  'unauthorized',
  'invalid-credentials',
  'refresh-token-reused',
  'forbidden',
  'email-not-verified',
  'reauthentication-failed',
  'terms-not-accepted',
  'not-found',
  'version-conflict',
  'attempt-finished',
  'already-member',
  'idempotency-key-in-progress',
  'attempt-in-progress',
  'owner-has-courses',
  'has-dependencies',
  'course-completed',
  'owner-cannot-leave',
  'owner-cannot-be-removed',
  'report-already-open',
  'question-not-draft',
  'payload-too-large',
  'unsupported-media-type',
  'email-domain-not-allowed',
  'pdf-no-text-layer',
  'pdf-too-long',
  'attempt-expired',
  'option-not-in-question',
  'invite-code-invalid',
  'insufficient-question-pool',
  'mock-test-closed',
  'idempotency-key-mismatch',
  'plan-empty',
  'password-too-common',
  'question-not-editable',
  'import-invalid',
  'transfer-target-invalid',
  'terms-version-mismatch',
  'invalid-reference',
  'upgrade-required',
  'rate-limited',
  'budget-exceeded',
  'internal-error',
  'service-unavailable',
  // Поза контрактом: стан каркаса до реалізації бізнес-логіки (docs/3_implementation.md).
  'not-implemented',
]);

/** @typedef {typeof PROBLEM_TYPES[number]} ProblemType */

export class DomainError extends Error {
  /**
   * @param {ProblemType} type
   * @param {{ detail?: string, extensions?: Record<string, unknown>,
   *   errors?: { pointer: string, detail: string }[], retryAfter?: number }} [options]
   */
  constructor(type, options = {}) {
    super(options.detail ?? type);
    this.type = type;
    this.detail = options.detail;
    this.extensions = options.extensions;
    this.errors = options.errors;
    this.retryAfter = options.retryAfter;
  }
}

export class NotImplementedError extends DomainError {
  /** @param {string} what */
  constructor(what) {
    super('not-implemented', { detail: `${what} is not implemented yet` });
  }
}

/** Доменна помилка BudgetGuard (§2.1.2): ErrorHandler → 429 budget-exceeded. */
export class BudgetExceededError extends DomainError {
  /** @param {number} retryAfter секунди до 00:00 UTC */
  constructor(retryAfter) {
    super('budget-exceeded', { retryAfter });
  }
}

/**
 * Помилка порту ILlmClient (§2.8.3, крок 7): адаптер класифікує відповідь провайдера, Core
 * вирішує, повторювати задачу чи перевести в dead.
 * kind: rejected — HTTP 400, 401, 403; rate-limited — 429; unavailable — 5xx або мережа;
 * timeout — тайм-аут виклику.
 */
export class LlmError extends Error {
  /**
   * @param {'rejected' | 'rate-limited' | 'unavailable' | 'timeout'} kind
   * @param {{ status?: number, retryAfterMs?: number, cause?: unknown }} [options]
   */
  constructor(kind, { status, retryAfterMs, cause } = {}) {
    super(`LLM ${kind}${status ? ` (HTTP ${status})` : ''}`, { cause });
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}
