// CourseController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту,
// схеми тіла і query за docs/api/openapi.yaml (CourseCreate, InviteCodeCreate, …).
import { z } from 'zod';
import { DomainError } from '../../../core/errors/index.js';
import { YEAR_2000_2099, YEAR_MESSAGE, pageQuery } from '../middleware/validation.js';
import { authenticated, requireCourseRole } from './access.js';

const title = z.string().min(1).max(200);
const eventDate = z.iso.date().regex(YEAR_2000_2099, YEAR_MESSAGE);
const position = z.int().min(1).max(500);
const eventType = z.enum(['current', 'module', 'credit', 'exam']);
const topicIds = z
  .array(z.uuid())
  .min(1)
  .max(100)
  .refine((a) => new Set(a).size === a.length, {
    message: 'Ідентифікатори тем не повторюються',
  });
const inviteCode = z.string().regex(/^[A-HJ-NP-Z2-9]{8}$/, 'Очікується код з 8 символів');

/** @typedef {import('../../../composition/createCore.js').Core} Core */
const courses = (/** @type {Core} */ core) => core.courses.courseService;
const invitations = (/** @type {Core} */ core) => core.courses.invitationService;
const userId = (/** @type {any} */ req) => /** @type {string} */ (req.user.id);
const courseId = (/** @type {import('express').Request} */ req) => String(req.params.courseId);
const param = (/** @type {import('express').Request} */ req, /** @type {string} */ name) =>
  String(req.params[name]);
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
    reauthenticates: true,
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
      await courses(core).removeMember(userId(req), courseId(req), param(req, 'userId'));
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
        param(req, 'inviteCodeId'),
      );
      res.status(204).end();
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/topics',
    operationId: 'listTopics',
    access: requireCourseRole('owner', 'co_instructor', 'student'),
    schema: { query: z.object({ includeArchived: z.stringbool().default(false) }).strict() },
    handler: (core) => async (req, res) => {
      const { includeArchived } = /** @type {any} */ (req.query);
      res.json(await courses(core).listTopics(courseId(req), includeArchived));
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/topics',
    operationId: 'createTopic',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { body: z.object({ title, position: position.optional() }).strict() },
    handler: (core) => async (req, res) => {
      res.status(201).json(await courses(core).createTopic(userId(req), courseId(req), req.body));
    },
  },
  {
    method: 'patch',
    path: '/courses/:courseId/topics/:topicId',
    operationId: 'updateTopic',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: {
      body: z
        .object({
          title: title.optional(),
          position: position.optional(),
          archived: z.boolean().optional(),
        })
        .strict()
        .refine((b) => Object.keys(b).length >= 1, 'Потрібне щонайменше одне поле'),
    },
    handler: (core) => async (req, res) => {
      res.json(
        await courses(core).updateTopic(
          userId(req),
          courseId(req),
          param(req, 'topicId'),
          req.body,
        ),
      );
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/control-events',
    operationId: 'listControlEvents',
    access: requireCourseRole('owner', 'co_instructor', 'student'),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(await courses(core).listControlEvents(courseId(req), page(req)));
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/control-events',
    operationId: 'createControlEvent',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: {
      body: z.object({ type: eventType, title, eventDate, topicIds }).strict(),
    },
    handler: (core) => async (req, res) => {
      res
        .status(201)
        .json(await courses(core).createControlEvent(userId(req), courseId(req), req.body));
    },
  },
  {
    method: 'patch',
    path: '/courses/:courseId/control-events/:controlEventId',
    operationId: 'updateControlEvent',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: {
      body: z
        .object({
          type: eventType.optional(),
          title: title.optional(),
          eventDate: eventDate.optional(),
          topicIds: topicIds.optional(),
        })
        .strict()
        .refine((b) => Object.keys(b).length >= 1, 'Потрібне щонайменше одне поле'),
    },
    handler: (core) => async (req, res) => {
      res.json(
        await courses(core).updateControlEvent(
          userId(req),
          courseId(req),
          param(req, 'controlEventId'),
          req.body,
        ),
      );
    },
  },
  {
    method: 'delete',
    path: '/courses/:courseId/control-events/:controlEventId',
    operationId: 'deleteControlEvent',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      await courses(core).deleteControlEvent(
        userId(req),
        courseId(req),
        param(req, 'controlEventId'),
      );
      res.status(204).end();
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/lecture-materials',
    operationId: 'listLectureMaterials',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(await courses(core).listLectureMaterials(courseId(req), page(req)));
    },
  },
  {
    method: 'delete',
    path: '/courses/:courseId/lecture-materials/:lectureMaterialId',
    operationId: 'deleteLectureMaterial',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      await courses(core).deleteLectureMaterial(
        userId(req),
        courseId(req),
        param(req, 'lectureMaterialId'),
      );
      res.status(204).end();
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/topics/:topicId/lecture-materials',
    operationId: 'uploadLectureMaterial',
    access: requireCourseRole('owner', 'co_instructor'),
    upload: 'pdf',
    schema: { body: z.object({}).strict() }, // LectureMaterialUpload: лише частина file
    handler: (core) => async (req, res) => {
      const file = req.file;
      if (!file)
        throw new DomainError('validation-error', {
          errors: [{ pointer: '/file', detail: 'Потрібна частина file з PDF' }],
        });
      res.status(201).json(
        await courses(core).uploadLectureMaterial(
          userId(req),
          courseId(req),
          param(req, 'topicId'),
          {
            path: file.path,
            // multer декодує ім'я як latin1; клієнт надсилає UTF-8.
            originalName: Buffer.from(file.originalname, 'latin1').toString('utf8').slice(0, 255),
            size: file.size,
          },
        ),
      );
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/source-tests',
    operationId: 'listSourceTests',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(await courses(core).listSourceTests(courseId(req), page(req)));
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/control-events/:controlEventId/source-tests',
    operationId: 'uploadSourceTest',
    access: requireCourseRole('owner', 'co_instructor'),
    upload: 'pdf',
    // SourceTestUpload: поля multipart — рядки; structure — частина application/json.
    schema: {
      body: z
        .object({
          timeLimitMinutes: z.coerce.number().int().min(1).max(240),
          structure: z.preprocess(
            (v) => {
              try {
                return typeof v === 'string' ? JSON.parse(v) : v;
              } catch {
                return v;
              }
            },
            z
              .array(
                z
                  .object({
                    topicId: z.uuid(),
                    questionType: z.enum(['single', 'multi']),
                    questionCount: z.int().min(1).max(100),
                  })
                  .strict(),
              )
              .min(1)
              .max(200),
          ),
        })
        .strict(),
    },
    handler: (core) => async (req, res) => {
      const file = req.file;
      if (!file)
        throw new DomainError('validation-error', {
          errors: [{ pointer: '/file', detail: 'Потрібна частина file з PDF' }],
        });
      res.status(201).json(
        await courses(core).uploadSourceTest(
          userId(req),
          courseId(req),
          param(req, 'controlEventId'),
          {
            path: file.path,
            originalName: Buffer.from(file.originalname, 'latin1').toString('utf8').slice(0, 255),
            size: file.size,
          },
          req.body,
        ),
      );
    },
  },
];
