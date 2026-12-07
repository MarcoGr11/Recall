import { describe, expect, it } from 'vitest';
import { authenticated, requireCourseRole } from '../../src/inbound/http/routes/access.js';
import { createTestApp } from '../helpers/app.js';

const route = (/** @type {any} */ extra) => ({
  method: 'get',
  path: '/x',
  operationId: 'x',
  ...extra,
});

describe('route registry', () => {
  it('fails to start when a route has no access declaration', async () => {
    await expect(createTestApp({ routes: [route({})] })).rejects.toThrow(
      /missing access declaration/,
    );
  });

  it('rejects requireCourseRole on a path without :courseId', async () => {
    await expect(
      createTestApp({ routes: [route({ access: requireCourseRole('owner') })] }),
    ).rejects.toThrow(/needs :courseId/);
  });

  it('rejects duplicate routes', async () => {
    const r = route({ access: authenticated() });
    await expect(createTestApp({ routes: [r, r] })).rejects.toThrow(/duplicate/);
  });
});
