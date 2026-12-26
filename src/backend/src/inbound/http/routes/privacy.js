// PrivacyController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { z } from 'zod';
import { authenticated } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/me/deletion',
    operationId: 'deleteMyAccount',
    access: authenticated(),
    reauthenticates: true,
    schema: { body: z.object({ password: z.string().min(1).max(128) }).strict() },
    handler: (core) => async (req, res) => {
      await core.privacy.privacyService.deleteAccount(
        /** @type {any} */ (req).user.id,
        req.body.password,
      );
      res.status(204).end();
    },
  },
];
