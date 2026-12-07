// AppVersionMiddleware (табл. 2.11): X-App-Version < MIN_APP_VERSION → 426 (SRS-FUN-81);
// для автентифікованих запитів — перевірка прийняття умов використання (SRS-FUN-82).
import { DomainError } from '../../../core/errors/index.js';

/** @param {string} v */
const parse = (v) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);

/** @param {string} minVersion @returns {import('express').RequestHandler} */
export function appVersion(minVersion) {
  const min = /** @type {number[]} */ (parse(minVersion));
  return (req, _res, next) => {
    const header = req.get('X-App-Version');
    if (header === undefined) return next(); // браузер, скрипти оператора
    const v = parse(header);
    if (!v)
      return next(
        new DomainError('validation-error', {
          errors: [
            { pointer: '/headers/x-app-version', detail: 'Очікується версія MAJOR.MINOR.PATCH' },
          ],
        }),
      );
    const cmp = v.map((x, i) => Math.sign(x - min[i])).find((s) => s !== 0) ?? 0;
    next(cmp < 0 ? new DomainError('upgrade-required') : undefined);
  };
}

/**
 * @param {import('../../../core/modules/identity/index.js').AuthService} authService
 * @returns {import('express').RequestHandler}
 */
export const termsAccepted = (authService) => (req, _res, next) => {
  authService.assertTermsAccepted(/** @type {any} */ (req).user.id).then(() => next(), next);
};
