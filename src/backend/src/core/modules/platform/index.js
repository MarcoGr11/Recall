// Модуль platform (табл. 2.2): HealthService (SRS-NFR-OBS-02).

/** @typedef {{ db: 'up' | 'down', queue: 'up' | 'down' }} HealthStatus */

/** Межа перевірки: відповідь 503 встигає до тайм-ауту healthcheck docker (3 с, §2.5.1). */
export const HEALTH_TIMEOUT_MS = 1000;

export class HealthService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').IJobQueue} deps.jobQueue
   * @param {number} [timeoutMs] Межа очікування кожної перевірки.
   */
  constructor(deps, timeoutMs = HEALTH_TIMEOUT_MS) {
    this.deps = deps;
    this.timeoutMs = timeoutMs;
  }

  /** @returns {Promise<HealthStatus>} */
  async check() {
    /** @type {NodeJS.Timeout | undefined} */ let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(reject, this.timeoutMs);
    });
    const up = (/** @type {Promise<void>} */ p) =>
      Promise.race([p, timeout]).then(
        () => /** @type {const} */ ('up'),
        () => /** @type {const} */ ('down'),
      );
    const [db, queue] = await Promise.all([
      up(this.deps.transactionManager.ping()),
      up(this.deps.jobQueue.ping()),
    ]);
    clearTimeout(timer);
    return { db, queue };
  }
}
