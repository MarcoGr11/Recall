// Зріз 9 «Видалення облікового запису» ↔ docs/api/openapi.yaml (набір перевірок —
// tests/helpers/slice.js). Бізнес-логіку на реальній БД перевіряє tests/integration/privacy.test.js.
import { expect, it } from 'vitest';
import { USER_ID } from '../helpers/app.js';
import { contractSlice } from '../helpers/slice.js';

/** @type {import('../helpers/slice.js').Slice} */
const SLICE = {
  deleteMyAccount: {
    method: 'post',
    path: '/me/deletion',
    body: { password: 'Kv9#plume-river' },
    service: 'privacyService',
    fn: 'deleteAccount',
    errors: { 403: ['reauthentication-failed'], 409: ['owner-has-courses'] },
  },
};

const { send, appWith, describeOperations } = contractSlice(SLICE);

describeOperations();

it('deleteMyAccount passes the token subject and the password to PrivacyService', async () => {
  /** @type {unknown[]} */ let args = [];
  const res = await send(
    await appWith('deleteMyAccount', async (/** @type {unknown[]} */ ...a) => {
      args = a;
    }),
    'deleteMyAccount',
  );
  expect(res.status).toBe(204);
  expect(args).toEqual([USER_ID, 'Kv9#plume-river']);
});

it('deleteMyAccount without password or with an empty one → 400', async () => {
  const app = await appWith('deleteMyAccount', async () => {});
  for (const body of [{}, { password: '' }, { password: 'x'.repeat(129) }]) {
    const res = await send(app, 'deleteMyAccount', { body });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].pointer).toBe('/password');
  }
});
