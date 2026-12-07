// MockTestController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { requireCourseRole } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/courses/:courseId/mock-tests',
    operationId: 'listMockTests',
    access: requireCourseRole('owner', 'co_instructor', 'student'),
  },
  {
    method: 'put',
    path: '/courses/:courseId/control-events/:controlEventId/mock-test',
    operationId: 'publishMockTest',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'delete',
    path: '/courses/:courseId/control-events/:controlEventId/mock-test',
    operationId: 'deleteMockTest',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/control-events/:controlEventId/mock-test/results',
    operationId: 'getMockTestResults',
    access: requireCourseRole('owner', 'co_instructor'),
  },
];
