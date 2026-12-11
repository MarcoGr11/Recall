// ModerationController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту,
// схеми QuestionCreate, QuestionUpdate, QuestionRetirement, QuestionApproval, QuestionRejection,
// QuestionBulkApproval за docs/api/openapi.yaml. Інваріант
// «single — рівно один правильний, multi — щонайменше один» перевіряє схема DTO (§2.7.1).
import { z } from 'zod';
import { optionsError } from '../../../core/modules/generation/index.js';
import { pageQuery } from '../middleware/validation.js';
import { requireCourseRole } from './access.js';

const questionType = z.enum(['single', 'multi']);
const stem = z.string().min(1).max(2000);
const explanation = z.string().max(2000).nullable();
const options = z
  .array(z.object({ text: z.string().min(1).max(500), isCorrect: z.boolean() }).strict())
  .min(2)
  .max(8);
const version = z.int().min(1);

/**
 * Правильні варіанти за типом; без типу або варіантів у тілі — перевіряє сервіс.
 * @param {{ type?: 'single' | 'multi', options?: { isCorrect: boolean }[] }} b
 * @param {z.RefinementCtx} ctx
 */
const correctOptions = (b, ctx) => {
  const message = b.type && b.options && optionsError(b.type, b.options);
  if (message) ctx.addIssue({ code: 'custom', path: ['options'], message });
};

/** @typedef {import('../../../composition/createCore.js').Core} Core */
const moderation = (/** @type {Core} */ core) => core.generation.moderationService;
const userId = (/** @type {any} */ req) => /** @type {string} */ (req.user.id);
const param = (/** @type {import('express').Request} */ req, /** @type {string} */ name) =>
  String(req.params[name]);

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/courses/:courseId/questions',
    operationId: 'listQuestions',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: {
      query: pageQuery.extend({
        status: z.enum(['draft', 'approved', 'rejected', 'retired']).default('draft'),
        topicId: z.uuid().optional(),
        generationJobId: z.uuid().optional(),
      }),
    },
    handler: (core) => async (req, res) => {
      const { page, limit, ...filter } = /** @type {any} */ (req.query);
      res.json(
        await moderation(core).listQuestions(param(req, 'courseId'), filter, { page, limit }),
      );
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions',
    operationId: 'createQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: {
      body: z
        .object({
          topicId: z.uuid(),
          type: questionType,
          stem,
          explanation: explanation.optional(),
          options,
          replacesQuestionId: z.uuid().optional(),
        })
        .strict()
        .superRefine(correctOptions),
    },
    handler: (core) => async (req, res) => {
      res
        .status(201)
        .json(await moderation(core).createQuestion(userId(req), param(req, 'courseId'), req.body));
    },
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
    schema: {
      body: z
        .object({
          items: z
            .array(z.object({ questionId: z.uuid(), version }).strict())
            .min(1)
            .max(100)
            .refine(
              (items) => new Set(items.map((i) => i.questionId)).size === items.length,
              'Питання повторюється',
            ),
        })
        .strict(),
    },
    handler: (core) => async (req, res) => {
      res.json(
        await moderation(core).approveQuestions(
          userId(req),
          param(req, 'courseId'),
          req.body.items,
        ),
      );
    },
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
    schema: {
      body: z
        .object({
          version,
          topicId: z.uuid().optional(),
          type: questionType.optional(),
          stem: stem.optional(),
          explanation: explanation.optional(),
          options: options.optional(),
        })
        .strict()
        .refine((b) => Object.keys(b).length >= 2, 'Потрібне щонайменше одне поле, крім version')
        .superRefine(correctOptions),
    },
    handler: (core) => async (req, res) => {
      res.json(
        await moderation(core).updateQuestion(
          userId(req),
          param(req, 'courseId'),
          param(req, 'questionId'),
          req.body,
        ),
      );
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions/:questionId/approval',
    operationId: 'approveQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { body: z.object({ version }).strict() },
    handler: (core) => async (req, res) => {
      res.json(
        await moderation(core).approveQuestion(
          userId(req),
          param(req, 'courseId'),
          param(req, 'questionId'),
          req.body,
        ),
      );
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions/:questionId/rejection',
    operationId: 'rejectQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { body: z.object({ version, reason: z.string().trim().min(1).max(500) }).strict() },
    handler: (core) => async (req, res) => {
      res.json(
        await moderation(core).rejectQuestion(
          userId(req),
          param(req, 'courseId'),
          param(req, 'questionId'),
          req.body,
        ),
      );
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions/:questionId/retirement',
    operationId: 'retireQuestion',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: {
      body: z.object({ version, voidAnswers: z.boolean().default(false) }).strict(),
    },
    handler: (core) => async (req, res) => {
      await moderation(core).retireQuestion(
        userId(req),
        param(req, 'courseId'),
        param(req, 'questionId'),
        req.body,
      );
      res.status(204).end();
    },
  },
  {
    method: 'post',
    path: '/courses/:courseId/questions/:questionId/reports',
    operationId: 'reportQuestion',
    access: requireCourseRole('student'),
  },
];
