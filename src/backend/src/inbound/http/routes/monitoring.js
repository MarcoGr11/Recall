// MonitoringController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { requireCourseRole } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/courses/:courseId/heatmap',
    operationId: 'getHeatmap',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/heatmap-export',
    operationId: 'exportHeatmap',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/live-attempts',
    operationId: 'listLiveAttempts',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'put',
    path: '/courses/:courseId/members/:userId/mastery-confirmations/:topicId',
    operationId: 'confirmMastery',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'delete',
    path: '/courses/:courseId/members/:userId/mastery-confirmations/:topicId',
    operationId: 'revokeMastery',
    access: requireCourseRole('owner', 'co_instructor'),
  },
];
