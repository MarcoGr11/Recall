// GenerationController (табл. 2.11, табл. 2.16): постановка задачі генерації (202 + Location,
// заголовок Idempotency-Key), стан і перелік задач курсу, стан бюджету; схеми GenerationJobCreate
// і параметри за docs/api/openapi.yaml.
import { z } from 'zod';
import { DomainError } from '../../../core/errors/index.js';
import { pageQuery } from '../middleware/validation.js';
import { requireCourseRole } from './access.js';

const jobStatus = z.enum(['queued', 'processing', 'done', 'failed', 'dead']);
const regenerate = z.boolean().default(false);
const jobCreate = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('lecture_test'),
      lectureMaterialId: z.uuid(),
      questionCount: z.int().min(5).max(20).default(10),
      regenerate,
    })
    .strict(),
  z.object({ type: z.literal('mock_questions'), sourceTestId: z.uuid(), regenerate }).strict(),
]);

/** @typedef {import('../../../composition/createCore.js').Core} Core */
const jobs = (/** @type {Core} */ core) => core.generation.generationJobService;
const courseId = (/** @type {import('express').Request} */ req) => String(req.params.courseId);

/** Обов'язковий заголовок Idempotency-Key — UUID клієнта (§2.5.2). @param {import('express').Request} req */
function idempotencyKey(req) {
  const key = req.get('Idempotency-Key') ?? '';
  if (!z.uuid().safeParse(key).success)
    throw new DomainError('validation-error', {
      errors: [{ pointer: '/headers/Idempotency-Key', detail: 'Очікується UUID' }],
    });
  return key.toLowerCase();
}

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/courses/:courseId/generation-jobs',
    operationId: 'createGenerationJob',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { body: jobCreate },
    handler: (core) => async (req, res) => {
      const items = await jobs(core).create(
        /** @type {any} */ (req).user.id,
        courseId(req),
        req.body,
        { idempotencyKey: idempotencyKey(req), requestId: res.locals.requestId },
      );
      res
        .status(202)
        .location(`/api/v1/courses/${courseId(req)}/generation-jobs/${items[0].id}`)
        .json({ items });
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/generation-jobs',
    operationId: 'listGenerationJobs',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { query: pageQuery.extend({ status: jobStatus.optional() }) },
    handler: (core) => async (req, res) => {
      const { page, limit, status } = /** @type {any} */ (req.query);
      res.json(await jobs(core).list(courseId(req), { status }, { page, limit }));
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/generation-jobs/:jobId',
    operationId: 'getGenerationJob',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      res.json(await jobs(core).get(courseId(req), String(req.params.jobId)));
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/generation-budget',
    operationId: 'getGenerationBudget',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      res.json(await core.generation.budgetGuard.status(courseId(req)));
    },
  },
];
