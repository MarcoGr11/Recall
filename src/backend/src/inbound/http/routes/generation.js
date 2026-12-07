// GenerationController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { requireCourseRole } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/courses/:courseId/generation-jobs',
    operationId: 'createGenerationJob',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/generation-jobs',
    operationId: 'listGenerationJobs',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/generation-jobs/:jobId',
    operationId: 'getGenerationJob',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/generation-budget',
    operationId: 'getGenerationBudget',
    access: requireCourseRole('owner', 'co_instructor'),
  },
];
