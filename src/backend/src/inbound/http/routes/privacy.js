// PrivacyController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { authenticated } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/me/deletion',
    operationId: 'deleteMyAccount',
    access: authenticated(),
  },
];
