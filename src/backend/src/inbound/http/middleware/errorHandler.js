// ErrorHandler (табл. 2.11): доменні помилки → HTTP у форматі RFC 9457; без stack trace і
// вхідних значень; деталі непередбачених помилок — лише в журналі за requestId.
import { DomainError } from '../../../core/errors/index.js';
import { PROBLEMS } from '../problems.js';

/** Помилки express.json і заголовків → тип проблеми. @param {any} err */
function toDomain(err) {
  if (err instanceof DomainError) return err;
  if (err?.type === 'entity.too.large') return new DomainError('payload-too-large');
  if (err?.type === 'entity.parse.failed')
    return new DomainError('validation-error', {
      errors: [{ pointer: '', detail: 'Тіло не є валідним JSON' }],
    });
  return null;
}

/** @param {import('pino').Logger} logger @returns {import('express').ErrorRequestHandler} */
export const errorHandler = (logger) => (err, req, res, _next) => {
  const domain = toDomain(err);
  const type = domain?.type ?? 'internal-error';
  const [status, title] = PROBLEMS[type];
  const sub = /** @type {any} */ (req).user?.id;

  if (!domain) logger.error({ err }, 'unhandled error');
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
