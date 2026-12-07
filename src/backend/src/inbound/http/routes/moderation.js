// ModerationController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { requireCourseRole } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/courses/:courseId/questions',
    operationId: 'listQuestions',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions',
    operationId: 'createQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/question-imports',
    operationId: 'importQuestions',
    access: requireCourseRole('owner', 'co_instructor'),
    upload: 'import',
  },
  {
    method: 'post',
    path: '/courses/:courseId/question-approvals',
    operationId: 'approveQuestions',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/question-reports',
    operationId: 'listQuestionReports',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'patch',
    path: '/courses/:courseId/question-reports/:reportId',
    operationId: 'resolveQuestionReport',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'patch',
    path: '/courses/:courseId/questions/:questionId',
    operationId: 'updateQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions/:questionId/approval',
    operationId: 'approveQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions/:questionId/rejection',
    operationId: 'rejectQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions/:questionId/retirement',
    operationId: 'retireQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions/:questionId/reports',
    operationId: 'reportQuestion',
    access: requireCourseRole('student'),
  },
];
