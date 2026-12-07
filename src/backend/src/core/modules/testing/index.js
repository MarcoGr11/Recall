// Модуль testing (табл. 2.2): TestDeliveryService, AttemptService, MockTestService.
// QualityScorer — чиста функція core/domain/qualityScorer.js.

/** Рандомізація, видача без ознаки правильності, серверний таймер (SRS-FUN-13…15). */
export class TestDeliveryService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IQuestionReadRepository} deps.questionReadRepository
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   */
  constructor(deps) {
    this.deps = deps;
  }
}

/**
 * Фіксація відповіді; завершення спроби транзакцією «результати + ReviewState»
 * (SRS-NFR-REL-01, §2.8.1). Єдиний виняток меж модулів — запис ReviewState через порт scheduling.
 */
export class AttemptService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('../../ports/index.js').IReviewStateRepository} deps.reviewStateRepository
   * @param {import('../monitoring/index.js').ProgressPublisher} deps.progressPublisher
   */
  constructor(deps) {
    this.deps = deps;
  }
}

/** Пробний тест за зразком: структура, пул 2 × структура, вибір питань (SRS-FUN-34…36). */
export class MockTestService {
  /**
   * @param {object} deps
   * @param {TestDeliveryService} deps.testDeliveryService
   * @param {import('../../ports/index.js').IQuestionReadRepository} deps.questionReadRepository
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   */
  constructor(deps) {
    this.deps = deps;
  }
}
