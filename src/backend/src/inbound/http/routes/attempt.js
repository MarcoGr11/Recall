// AttemptController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту,
// схеми тіла за docs/api/openapi.yaml (AttemptCreate, AnswerSubmit).
import { z } from 'zod';
import { authenticated } from './access.js';

const optionIds = z
  .array(z.uuid())
  .min(1)
  .max(8)
  .refine((a) => new Set(a).size === a.length, { message: 'Варіанти не повторюються' });

/** @typedef {import('../../../composition/createCore.js').Core} Core */
const attempts = (/** @type {Core} */ core) => core.testing.attemptService;
const userId = (/** @type {any} */ req) => /** @type {string} */ (req.user.id);
const attemptId = (/** @type {import('express').Request} */ req) => String(req.params.attemptId);

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/attempts',
    operationId: 'startAttempt',
    access: authenticated({ serviceRoles: ['student'] }),
    schema: {
      body: z.discriminatedUnion('mode', [
        z.object({ mode: z.literal('daily_plan') }).strict(),
        z.object({ mode: z.literal('practice'), courseId: z.uuid(), topicId: z.uuid() }).strict(),
        z
          .object({ mode: z.literal('mock_test'), courseId: z.uuid(), controlEventId: z.uuid() })
          .strict(),
      ]),
    },
    handler: (core) => async (req, res) => {
      const attempt =
        req.body.mode === 'mock_test'
          ? await core.testing.mockTestService.start(userId(req), req.body)
          : await core.testing.testDeliveryService.start(userId(req), req.body);
      res.status(201).location(`/api/v1/attempts/${attempt.id}`).json(attempt);
    },
  },
  {
    method: 'get',
    path: '/attempts/:attemptId',
    operationId: 'getAttempt',
    access: authenticated({ serviceRoles: ['student'] }),
    handler: (core) => async (req, res) => {
      res.json(await attempts(core).get(userId(req), attemptId(req)));
    },
  },
  {
    method: 'post',
    path: '/attempts/:attemptId/answers',
    operationId: 'submitAnswer',
    access: authenticated({ serviceRoles: ['student'] }),
    schema: { body: z.object({ questionId: z.uuid(), optionIds }).strict() },
    handler: (core) => async (req, res) => {
      res.json(await attempts(core).submitAnswer(userId(req), attemptId(req), req.body));
    },
  },
  {
    method: 'post',
    path: '/attempts/:attemptId/completion',
    operationId: 'finishAttempt',
    access: authenticated({ serviceRoles: ['student'] }),
    handler: (core) => async (req, res) => {
      res.json(await attempts(core).finish(userId(req), attemptId(req)));
    },
  },
];
