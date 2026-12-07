// CourseController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { authenticated, requireCourseRole } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/me/memberships',
    operationId: 'joinCourse',
    access: authenticated(),
  },
  {
    method: 'delete',
    path: '/me/memberships/:courseId',
    operationId: 'leaveCourse',
    access: authenticated(),
  },
  {
    method: 'get',
    path: '/courses',
    operationId: 'listMyCourses',
    access: authenticated(),
  },
  {
    method: 'post',
    path: '/courses',
    operationId: 'createCourse',
    access: authenticated(),
  },
  {
    method: 'get',
    path: '/courses/:courseId',
    operationId: 'getCourse',
    access: requireCourseRole('owner', 'co_instructor', 'student'),
  },
  {
    method: 'patch',
    path: '/courses/:courseId',
    operationId: 'updateCourse',
    access: requireCourseRole('owner'),
  },
  {
    method: 'delete',
    path: '/courses/:courseId',
    operationId: 'deleteCourse',
    access: requireCourseRole('owner'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/ownership-transfer',
    operationId: 'transferOwnership',
    access: requireCourseRole('owner'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/copies',
    operationId: 'copyCourse',
    access: requireCourseRole('owner'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/members',
    operationId: 'listMembers',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'delete',
    path: '/courses/:courseId/members/:userId',
    operationId: 'removeMember',
    access: requireCourseRole('owner'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/invite-codes',
    operationId: 'listInviteCodes',
    access: requireCourseRole('owner'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/invite-codes',
    operationId: 'createInviteCode',
    access: requireCourseRole('owner'),
  },
  {
    method: 'delete',
    path: '/courses/:courseId/invite-codes/:inviteCodeId',
    operationId: 'revokeInviteCode',
    access: requireCourseRole('owner'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/topics',
    operationId: 'listTopics',
    access: requireCourseRole('owner', 'co_instructor', 'student'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/topics',
    operationId: 'createTopic',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'patch',
    path: '/courses/:courseId/topics/:topicId',
    operationId: 'updateTopic',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/control-events',
    operationId: 'listControlEvents',
    access: requireCourseRole('owner', 'co_instructor', 'student'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/control-events',
    operationId: 'createControlEvent',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'patch',
    path: '/courses/:courseId/control-events/:controlEventId',
    operationId: 'updateControlEvent',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'delete',
    path: '/courses/:courseId/control-events/:controlEventId',
    operationId: 'deleteControlEvent',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'get',
    path: '/courses/:courseId/lecture-materials',
    operationId: 'listLectureMaterials',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'delete',
    path: '/courses/:courseId/lecture-materials/:lectureMaterialId',
    operationId: 'deleteLectureMaterial',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/topics/:topicId/lecture-materials',
    operationId: 'uploadLectureMaterial',
    access: requireCourseRole('owner', 'co_instructor'),
    upload: 'pdf',
  },
  {
    method: 'get',
    path: '/courses/:courseId/source-tests',
    operationId: 'listSourceTests',
    access: requireCourseRole('owner', 'co_instructor'),
  },
  {
    method: 'post',
    path: '/courses/:courseId/control-events/:controlEventId/source-tests',
    operationId: 'uploadSourceTest',
    access: requireCourseRole('owner', 'co_instructor'),
    upload: 'pdf',
  },
];
