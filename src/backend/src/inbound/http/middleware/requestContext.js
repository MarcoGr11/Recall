// RequestContext (рис. 2.3): requestId у AsyncLocalStorage для журналів і задач черги.
import { randomUUID } from 'node:crypto';
import { requestContext } from '../../../config/logger.js';

/** @type {import('express').RequestHandler} */
export const requestContextMiddleware = (_req, res, next) => {
  const requestId = randomUUID();
  res.locals.requestId = requestId;
  return requestContext.run({ requestId }, next);
};
