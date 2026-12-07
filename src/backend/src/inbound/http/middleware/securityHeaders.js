// SecurityHeaders (табл. 2.11): helmet, Cache-Control: no-store, nosniff; CORS не підключено.
import helmet from 'helmet';

const helmetMiddleware = helmet({ contentSecurityPolicy: false });

/** @type {import('express').RequestHandler} */
export const securityHeaders = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  return helmetMiddleware(req, res, next);
};
