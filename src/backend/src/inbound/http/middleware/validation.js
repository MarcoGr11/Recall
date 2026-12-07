// ValidationMiddleware (табл. 2.11, §2.4): zod у режимі .strict() — невідоме поле → 400;
// масив errors містить JSON Pointer і правило без вхідних значень.
import { z } from 'zod';
import { DomainError } from '../../../core/errors/index.js';

/**
 * @typedef {object} RequestSchema
 * @property {z.ZodObject} [params]
 * @property {z.ZodObject} [query]
 * @property {z.ZodType} [body]
 */

/** @param {RequestSchema} schema @returns {import('express').RequestHandler} */
export function validate(schema) {
  return (req, _res, next) => {
    /** @type {{ pointer: string, detail: string }[]} */
    const errors = [];
    for (const part of /** @type {const} */ (['params', 'query', 'body'])) {
      const s = schema[part];
      if (!s) continue;
      const result = s.safeParse(req[part] ?? {});
      if (result.success) {
        if (part === 'query') Object.defineProperty(req, 'query', { value: result.data });
        else req[part] = result.data;
        continue;
      }
      for (const issue of result.error.issues) {
        const path = issue.path.map(String).join('/');
        errors.push({
          pointer: part === 'body' ? `/${path}` : `/${part}/${path}`,
          detail: issue.message,
        });
      }
    }
    next(
      errors.length
        ? new DomainError('validation-error', { errors: errors.slice(0, 50) })
        : undefined,
    );
  };
}

/** Схема параметрів шляху: усі ідентифікатори — UUID (§2.5.1). @param {string[]} names */
export const uuidParams = (names) =>
  z.object(Object.fromEntries(names.map((n) => [n, z.uuid()]))).strict();

/** Пагінація (§2.5.1): page 1…100 (за замовчуванням 1), limit 1…100 (за замовчуванням 20). */
export const pageQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
