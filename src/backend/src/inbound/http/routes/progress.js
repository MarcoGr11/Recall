// ProgressController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { authenticated } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/me/topics',
    operationId: 'listMyTopics',
    access: authenticated(),
  },
  {
    method: 'get',
    path: '/me/attempts',
    operationId: 'listMyAttempts',
    access: authenticated(),
  },
];
