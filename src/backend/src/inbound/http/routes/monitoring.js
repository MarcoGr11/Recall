// MonitoringController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту;
// теплова карта, знімок активних спроб, підтвердження і відкликання засвоєння.
import { pageQuery } from '../middleware/validation.js';
import { requireCourseRole } from './access.js';

/** @typedef {import('../../../composition/createCore.js').Core} Core */
const mastery = (/** @type {Core} */ core) => core.monitoring.masteryService;
const userId = (/** @type {any} */ req) => /** @type {string} */ (req.user.id);
const param = (/** @type {import('express').Request} */ req, /** @type {string} */ name) =>
  String(req.params[name]);

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/courses/:courseId/heatmap',
    operationId: 'getHeatmap',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(
        await mastery(core).heatmap(
          userId(req),
          param(req, 'courseId'),
          /** @type {any} */ (req.query),
        ),
      );
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/heatmap-export',
    operationId: 'exportHeatmap',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      const csv = await mastery(core).exportHeatmap(userId(req), param(req, 'courseId'));
      res
        .type('text/csv; charset=utf-8')
        .set('Content-Disposition', 'attachment; filename="heatmap.csv"') // як у контракті
        .send(csv);
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/live-attempts',
    operationId: 'listLiveAttempts',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      res.json(await core.monitoring.antiCheatEventService.listLive(param(req, 'courseId')));
    },
  },
  {
    method: 'put',
    path: '/courses/:courseId/members/:userId/mastery-confirmations/:topicId',
    operationId: 'confirmMastery',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      const { created, confirmation } = await mastery(core).confirm(
        userId(req),
        param(req, 'courseId'),
        param(req, 'userId'),
        param(req, 'topicId'),
      );
      res.status(created ? 201 : 200).json(confirmation);
    },
  },
  {
    method: 'delete',
    path: '/courses/:courseId/members/:userId/mastery-confirmations/:topicId',
    operationId: 'revokeMastery',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      await mastery(core).revoke(
        userId(req),
        param(req, 'courseId'),
        param(req, 'userId'),
        param(req, 'topicId'),
      );
      res.status(204).end();
    },
  },
];
