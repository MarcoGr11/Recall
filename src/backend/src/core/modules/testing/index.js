// Модуль testing (табл. 2.2): TestDeliveryService, AttemptService, MockTestService.
// QualityScorer — чиста функція core/domain/qualityScorer.js.
export { AttemptService } from './attemptService.js';
export { TestDeliveryService } from './testDeliveryService.js';

/** Пробний тест за зразком: структура, пул 2 × структура, вибір питань (SRS-FUN-34…36). */
export class MockTestService {
  /**
   * @param {object} deps
   * @param {import('./testDeliveryService.js').TestDeliveryService} deps.testDeliveryService
   * @param {import('../../ports/index.js').IQuestionReadRepository} deps.questionReadRepository
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   */
  constructor(deps) {
    this.deps = deps;
  }
}
