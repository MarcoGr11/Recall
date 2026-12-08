// ProgressController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { pageQuery } from '../middleware/validation.js';
import { authenticated } from './access.js';

const userId = (/** @type {any} */ req) => /** @type {string} */ (req.user.id);

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/me/topics',
    operationId: 'listMyTopics',
    access: authenticated(),
    handler: (core) => async (req, res) => {
      res.json(await core.monitoring.masteryService.listMyTopics(userId(req)));
    },
  },
  {
    method: 'get',
    path: '/me/attempts',
    operationId: 'listMyAttempts',
    access: authenticated(),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      const page = /** @type {{ page: number, limit: number }} */ (
        /** @type {unknown} */ (req.query)
      );
      res.json(await core.testing.attemptService.listMine(userId(req), page));
    },
  },
];
