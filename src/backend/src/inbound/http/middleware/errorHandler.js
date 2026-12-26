// ErrorHandler (табл. 2.11): доменні помилки → HTTP у форматі RFC 9457; без stack trace і
// вхідних значень; деталі непередбачених помилок — лише в журналі за requestId.
import { DomainError } from '../../../core/errors/index.js';
import { PROBLEMS } from '../problems.js';

// Тимчасові збої PostgreSQL і мережі (§2.5.1): SQLSTATE класів 08 (з'єднання), 40 (відкат
// транзакції: deadlock, серіалізація), 57 (втручання оператора, statement_timeout), мережеві
// коди Node.js і тайм-аути драйвера pg. Повтор запиту безпечний → 503 з Retry-After.
const TRANSIENT_SQLSTATE = /^(08|40|57)[0-9A-Z]{3}$/;
const TRANSIENT_NET = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
]);
const TRANSIENT_PG =
  /^(Query read timeout|timeout exceeded when trying to connect|Connection terminated|Client has encountered a connection error)/;
export const TRANSIENT_RETRY_AFTER = 2;

// Значення, яке PostgreSQL не може зберегти (SEC-01): 22007/22008 — дата поза межами, 22021 —
// NUL-байт, 22P02 — невірний формат. Запасний рубіж після схем DTO, тому запис warn лишається.
const INVALID_INPUT_SQLSTATE = /^(22007|22008|22021|22P02)$/;

/** @param {any} err */
export const isTransient = (err) =>
  TRANSIENT_SQLSTATE.test(err?.code ?? '') ||
  TRANSIENT_NET.has(err?.code) ||
  TRANSIENT_PG.test(err?.message ?? '');

/** @param {string} detail */
const badRequest = (detail) =>
  new DomainError('validation-error', { errors: [{ pointer: '', detail }] });

/** Помилки express.json, шляху, значень для БД і тимчасові збої → тип проблеми. @param {any} err */
function toDomain(err) {
  if (err instanceof DomainError) return err;
  if (isTransient(err))
    return new DomainError('service-unavailable', { retryAfter: TRANSIENT_RETRY_AFTER });
  if (err?.type === 'entity.too.large') return new DomainError('payload-too-large');
  if (err?.type === 'entity.parse.failed') return badRequest('Тіло не є валідним JSON');
  // Решта помилок body-parser (http-errors: expose лише для 4xx): charset, стиснення, обрив тіла.
  if (err?.expose)
    return err.status === 415
      ? new DomainError('unsupported-media-type')
      : badRequest('Тіло не вдалося прочитати');
  if (err instanceof URIError) return badRequest('Шлях містить невірне %-кодування');
  if (INVALID_INPUT_SQLSTATE.test(err?.code ?? '')) return badRequest('Недопустиме значення');
  return null;
}

/** @param {import('pino').Logger} logger @returns {import('express').ErrorRequestHandler} */
export const errorHandler = (logger) => (err, req, res, _next) => {
  const domain = toDomain(err);
  const type = domain?.type ?? 'internal-error';
  const [status, title] = PROBLEMS[type];
  res.locals.problemType = type; // лічильники невдалих перевірок пароля (rateLimiters.js)
  const sub = /** @type {any} */ (req).user?.id;

  if (!domain) logger.error({ err }, 'unhandled error');
  else if (status === 503 && !(err instanceof DomainError))
    logger.warn({ err, status, type }, 'transient failure');
  else if (INVALID_INPUT_SQLSTATE.test(err?.code ?? ''))
    logger.warn({ err, status, type }, 'value rejected by PostgreSQL');
  else if ([401, 403, 404, 429].includes(status))
    logger.warn({ status, type, sub }, 'request rejected');

  if (domain?.retryAfter) res.setHeader('Retry-After', String(domain.retryAfter));
  res
    .status(status)
    .type('application/problem+json')
    .json({
      type: `/problems/${type}`,
      title,
      status,
      ...(domain?.detail && { detail: domain.detail }),
      instance: req.originalUrl.split('?')[0],
      requestId: res.locals.requestId,
      ...(domain?.errors && { errors: domain.errors }),
      ...domain?.extensions,
    });
};
