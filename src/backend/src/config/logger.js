// Logger (табл. 2.11, SRS-NFR-OBS-01): JSON у stdout, requestId у кожному записі,
// redact секретів і маскування поштової адреси (§2.4).
import { AsyncLocalStorage } from 'node:async_hooks';
import pino from 'pino';

/** Контекст запиту або задачі: { requestId }. Заповнює RequestContext і обробники задач. */
export const requestContext = new AsyncLocalStorage();

const REDACT = [
  'req.headers.authorization',
  '*.password',
  '*.newPassword',
  '*.refreshToken',
  '*.token',
  '*.code',
  '*.email',
  '*.to',
];

/** @param {string} value */
export const maskEmail = (value) =>
  typeof value === 'string' ? value.replace(/^(.).*(@.*)$/, '$1***$2') : '[Redacted]';

/**
 * @param {{ level?: string, name: string }} options
 * @param {import('pino').DestinationStream} [destination] За замовчуванням — stdout.
 */
export function createLogger({ level = 'info', name }, destination) {
  return pino(
    {
      name,
      level,
      redact: {
        paths: REDACT,
        censor: (value, path) =>
          ['email', 'to'].includes(path.at(-1) ?? '') ? maskEmail(String(value)) : '[Redacted]',
      },
      mixin: () => requestContext.getStore() ?? {},
    },
    destination,
  );
}
