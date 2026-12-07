// AntiCheatController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { authenticated } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/attempts/:attemptId/events',
    operationId: 'recordAttemptEvents',
    access: authenticated({ serviceRoles: ['student'] }),
  },
];
