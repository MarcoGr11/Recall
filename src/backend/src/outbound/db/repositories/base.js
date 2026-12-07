// Базовий клас Pg*Repository (табл. 2.11): правила — §2.3.3 (параметризовані запити,
// фільтр за courseId/userId, явний перелік полів).
export class PgRepository {
  /** @param {import('../transactionManager.js').PgTransactionManager} tx */
  constructor(tx) {
    this.tx = tx;
  }
}
