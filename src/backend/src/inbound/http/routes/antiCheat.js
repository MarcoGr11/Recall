// AntiCheatController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту,
// схема тіла AttemptEventBatch за docs/api/openapi.yaml.
import { z } from 'zod';
import { YEAR_2000_2099, YEAR_MESSAGE } from '../middleware/validation.js';
import { authenticated } from './access.js';

const event = z
  .object({
    clientEventId: z.uuid(),
    type: z.enum(['app_background', 'app_foreground', 'screenshot', 'screen_recording']),
    // У UTC: PostgreSQL не приймає зміщення понад ±15:59, яке дозволяє RFC 3339.
    occurredAt: z.iso
      .datetime({ offset: true })
      .regex(YEAR_2000_2099, YEAR_MESSAGE)
      .transform((s) => new Date(s).toISOString()),
    durationMs: z.int().min(0).max(86_400_000).nullable().optional(),
  })
  .strict();

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/attempts/:attemptId/events',
    operationId: 'recordAttemptEvents',
    access: authenticated({ serviceRoles: ['student'] }),
    schema: {
      body: z
        .object({
          events: z.array(event).min(1).max(100).optional(),
          totals: z
            .object({ exitCount: z.int().min(0).max(1000), awayMs: z.int().min(0).max(86_400_000) })
            .strict()
            .optional(),
        })
        .strict()
        .refine((b) => b.events || b.totals, { message: 'Потрібне поле events або totals' }),
    },
    handler: (core) => async (req, res) => {
      const result = await core.monitoring.antiCheatEventService.record(
        /** @type {any} */ (req).user.id,
        String(req.params.attemptId),
        req.body,
      );
      res.json(result);
    },
  },
];
