// MockTestController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту,
// схема тіла MockTestPublish за docs/api/openapi.yaml.
import { z } from 'zod';
import { pageQuery } from '../middleware/validation.js';
import { requireCourseRole } from './access.js';

/** @typedef {import('../../../composition/createCore.js').Core} Core */
const mockTests = (/** @type {Core} */ core) => core.testing.mockTestService;
const userId = (/** @type {any} */ req) => /** @type {string} */ (req.user.id);
const param = (/** @type {import('express').Request} */ req, /** @type {string} */ name) =>
  String(req.params[name]);
const page = (/** @type {import('express').Request} */ req) =>
  /** @type {{ page: number, limit: number }} */ (/** @type {unknown} */ (req.query));

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'get',
    path: '/courses/:courseId/mock-tests',
    operationId: 'listMockTests',
    access: requireCourseRole('owner', 'co_instructor', 'student'),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(await mockTests(core).list(param(req, 'courseId'), page(req)));
    },
  },
  {
    method: 'put',
    path: '/courses/:courseId/control-events/:controlEventId/mock-test',
    operationId: 'publishMockTest',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { body: z.object({ sourceTestId: z.uuid() }).strict() },
    handler: (core) => async (req, res) => {
      const { created, mockTest } = await mockTests(core).publish(
        userId(req),
        param(req, 'courseId'),
        param(req, 'controlEventId'),
        req.body,
      );
      res.status(created ? 201 : 200).json(mockTest);
    },
  },
  {
    method: 'delete',
    path: '/courses/:courseId/control-events/:controlEventId/mock-test',
    operationId: 'deleteMockTest',
    access: requireCourseRole('owner', 'co_instructor'),
    handler: (core) => async (req, res) => {
      await mockTests(core).delete(
        userId(req),
        param(req, 'courseId'),
        param(req, 'controlEventId'),
      );
      res.status(204).end();
    },
  },
  {
    method: 'get',
    path: '/courses/:courseId/control-events/:controlEventId/mock-test/results',
    operationId: 'getMockTestResults',
    access: requireCourseRole('owner', 'co_instructor'),
    schema: { query: pageQuery },
    handler: (core) => async (req, res) => {
      res.json(
        await mockTests(core).results(
          param(req, 'courseId'),
          param(req, 'controlEventId'),
          page(req),
        ),
      );
    },
  },
];
