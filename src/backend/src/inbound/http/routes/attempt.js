// AttemptController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { authenticated } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/attempts',
    operationId: 'startAttempt',
    access: authenticated({ serviceRoles: ['student'] }),
  },
  {
    method: 'get',
    path: '/attempts/:attemptId',
    operationId: 'getAttempt',
    access: authenticated({ serviceRoles: ['student'] }),
  },
  {
    method: 'post',
    path: '/attempts/:attemptId/answers',
    operationId: 'submitAnswer',
    access: authenticated({ serviceRoles: ['student'] }),
  },
  {
    method: 'post',
    path: '/attempts/:attemptId/completion',
    operationId: 'finishAttempt',
    access: authenticated({ serviceRoles: ['student'] }),
  },
];
