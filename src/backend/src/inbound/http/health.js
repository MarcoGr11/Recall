// HealthController (табл. 2.11, SRS-NFR-OBS-02): GET /health поза контрактом /api/v1, лише у
// внутрішній мережі. 200 за доступності PostgreSQL, 503 — за недоступності; Redis — поле queue.

/**
 * @param {import('../../core/modules/platform/index.js').HealthService} healthService
 * @returns {import('express').RequestHandler}
 */
export const healthController = (healthService) => async (_req, res) => {
  const { db, queue } = await healthService.check();
  res
    .status(db === 'up' ? 200 : 503)
    .json({ status: db === 'up' ? 'ok' : 'unavailable', db, queue });
};
