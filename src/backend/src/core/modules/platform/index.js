// Модуль platform (табл. 2.2): HealthService (SRS-NFR-OBS-02).

/** @typedef {{ db: 'up' | 'down', queue: 'up' | 'down' }} HealthStatus */

export class HealthService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').IJobQueue} deps.jobQueue
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** @returns {Promise<HealthStatus>} */
  async check() {
    const up = (/** @type {Promise<void>} */ p) =>
      p.then(
        () => /** @type {const} */ ('up'),
        () => /** @type {const} */ ('down'),
      );
    const [db, queue] = await Promise.all([
      up(this.deps.transactionManager.ping()),
      up(this.deps.jobQueue.ping()),
    ]);
    return { db, queue };
  }
}
