// CourseController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту,
// схеми тіла і query за docs/api/openapi.yaml (CourseCreate, InviteCodeCreate, …).
import { z } from 'zod';
import { pageQuery } from '../middleware/validation.js';
import { authenticated, requireCourseRole } from './access.js';

const title = z.string().min(1).max(200);
const inviteCode = z.string().regex(/^[A-HJ-NP-Z2-9]{8}$/, 'Очікується код з 8 символів');

/** @typedef {import('../../../composition/createCore.js').Core} Core */
const courses = (/** @type {Core} */ core) => core.courses.courseService;
const invitations = (/** @type {Core} */ core) => core.courses.invitationService;
const userId = (/** @type {any} */ req) => /** @type {string} */ (req.user.id);
const courseId = (/** @type {import('express').Request} */ req) => String(req.params.courseId);
const page = (/** @type {import('express').Request} */ req) =>
  /** @type {{ page: number, limit: number }} */ (/** @type {unknown} */ (req.query));

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/me/memberships',
    operationId: 'joinCourse',
    access: authenticated(),
    limit: 'join',
    schema: { body: z.object({ code: inviteCode }).strict() },
    handler: (core) => async (req, res) => {
      res.status(201).json(await invitations(core).joinCourse(userId(req), req.body.code));
    },
  },
  {
    method: 'delete',
    path: '/me/memberships/:courseId',
    operationId: 'leaveCourse',
    access: authenticated(),
    handler: (core) => async (req, res) => {
      await courses(core).leaveCourse(userId(req), courseId(req));
      res.status(204).end();
    },
  },
  {
    method: 'get',
    path: '/courses',
    operationId: 'listMyCourses',
    access: authenticated(),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(await courses(core).listMyCourses(userId(req), page(req)));
    },
  },
  {
    method: 'post',
    path: '/courses',
    operationId: 'createCourse',
    access: authenticated(),
    schema: {
      body: z
        .object({ title, topics: z.array(z.object({ title }).strict()).max(100).optional() })
        .strict(),
    },
    handler: (core) => async (req, res) => {
      const course = await courses(core).createCourse(userId(req), req.body);
      res.status(201).location(`/api/v1/courses/${course.id}`).json(course);
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId',
    operationId: 'getCourse',
    access: requireCourseRole('owner', 'co_instructor', 'student'),
    handler: (core) => async (req, res) => {
      res.json(await courses(core).getCourse(userId(req), courseId(req)));
    },
  },
  {
    method: 'patch',
    path: '/courses/:courseId',
    operationId: 'updateCourse',
    access: requireCourseRole('owner'),
    schema: { body: z.object({ title }).strict() },
    handler: (core) => async (req, res) => {
      res.json(await courses(core).updateCourse(userId(req), courseId(req), req.body.title));
    },
  },
  {
    method: 'delete',
    path: '/courses/:courseId',
    operationId: 'deleteCourse',
    access: requireCourseRole('owner'),
    handler: (core) => async (req, res) => {
      await courses(core).deleteCourse(userId(req), courseId(req));
      res.status(204).end();
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/ownership-transfer',
    operationId: 'transferOwnership',
    access: requireCourseRole('owner'),
    schema: {
      body: z.object({ newOwnerId: z.uuid(), password: z.string().min(1).max(128) }).strict(),
    },
    handler: (core) => async (req, res) => {
      await courses(core).transferOwnership(userId(req), courseId(req), req.body);
      res.status(204).end();
    },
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
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(await courses(core).listMembers(courseId(req), page(req)));
    },
  },
  {
    method: 'delete',
    path: '/courses/:courseId/members/:userId',
    operationId: 'removeMember',
    access: requireCourseRole('owner'),
    handler: (core) => async (req, res) => {
      await courses(core).removeMember(userId(req), courseId(req), String(req.params.userId));
      res.status(204).end();
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/invite-codes',
    operationId: 'listInviteCodes',
    access: requireCourseRole('owner'),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(await invitations(core).listInviteCodes(courseId(req), page(req)));
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/invite-codes',
    operationId: 'createInviteCode',
    access: requireCourseRole('owner'),
    schema: {
      body: z
        .object({
          role: z.enum(['co_instructor', 'student']),
          expiresInDays: z.int().min(1).max(30).optional(),
        })
        .strict(),
    },
    handler: (core) => async (req, res) => {
      res
        .status(201)
        .json(await invitations(core).createInviteCode(userId(req), courseId(req), req.body));
    },
  },
  {
    method: 'delete',
    path: '/courses/:courseId/invite-codes/:inviteCodeId',
    operationId: 'revokeInviteCode',
    access: requireCourseRole('owner'),
    handler: (core) => async (req, res) => {
      await invitations(core).revokeInviteCode(
        userId(req),
        courseId(req),
        String(req.params.inviteCodeId),
      );
      res.status(204).end();
    },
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
