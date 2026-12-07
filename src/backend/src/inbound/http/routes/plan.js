// PlanController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { authenticated } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/me/daily-plan',
    operationId: 'getDailyPlan',
    access: authenticated({ serviceRoles: ['student'] }),
  },
];
