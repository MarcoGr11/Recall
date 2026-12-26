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

/**
 * Рядки з U+0000: PostgreSQL їх не зберігає (SEC-01). Перевірка вже розібраних даних охоплює всі
 * маршрути, зокрема JSON у полі multipart.
 * @param {unknown} value @param {(string | number)[]} [path] @returns {(string | number)[][]}
 */
const nulPaths = (value, path = []) => {
  if (typeof value === 'string') return value.includes('\0') ? [path] : [];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => nulPaths(v, [...path, k]));
};

/** @param {RequestSchema} schema @returns {import('express').RequestHandler} */
export function validate(schema) {
  return (req, _res, next) => {
    /** @type {{ pointer: string, detail: string }[]} */
    const errors = [];
    for (const part of /** @type {const} */ (['params', 'query', 'body'])) {
      const s = schema[part];
      if (!s) continue;
      const result = s.safeParse(req[part] ?? {});
      const nul = result.success ? nulPaths(result.data) : [];
      if (result.success && !nul.length) {
        if (part === 'query') Object.defineProperty(req, 'query', { value: result.data });
        else req[part] = result.data;
        continue;
      }
      const issues =
        result.error?.issues ??
        nul.map((path) => ({ path, message: 'Символ U+0000 недопустимий' }));
      for (const issue of issues) {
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

/** Дати й моменти часу від клієнта — лише 2000–2099 роки: решта — помилка вводу або годинника. */
export const YEAR_2000_2099 = /^20\d{2}-/;
export const YEAR_MESSAGE = 'Очікується рік від 2000 до 2099';

/** Пагінація (§2.5.1): page 1…100 (за замовчуванням 1), limit 1…100 (за замовчуванням 20). */
export const pageQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
