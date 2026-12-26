// JwtAuthMiddleware (табл. 2.11, §2.4): лише HS256, обов'язкові sub, sid, iss, aud, iat, exp,
// розходження годинників ≤ 30 с, ключ за kid під час ротації секрету → 401.
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { DomainError } from '../../../core/errors/index.js';

/**
 * @param {{ JWT_SECRET: string, JWT_KID: string, JWT_PREVIOUS_SECRET?: string,
 *   JWT_PREVIOUS_KID?: string, JWT_ISSUER: string, JWT_AUDIENCE: string }} env
 * @returns {(token: string | undefined) => import('../../../core/ports/index.js').TokenUser}
 */
export function createTokenVerifier(env) {
  /** @type {Map<string, string>} */
  const keys = new Map([[env.JWT_KID, env.JWT_SECRET]]);
  if (env.JWT_PREVIOUS_KID && env.JWT_PREVIOUS_SECRET)
    keys.set(env.JWT_PREVIOUS_KID, env.JWT_PREVIOUS_SECRET);

  return (token) => {
    try {
      if (!token) throw new Error('missing token');
      const kid = jwt.decode(token, { complete: true })?.header.kid ?? env.JWT_KID;
      const secret = keys.get(kid);
      if (!secret) throw new Error('unknown kid');
      const payload = jwt.verify(token, secret, {
        algorithms: ['HS256'],
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        clockTolerance: 30,
      });
      if (
        typeof payload !== 'object' ||
        !z.uuid().safeParse(payload.sub).success ||
        !z.uuid().safeParse(payload.sid).success ||
        !payload.iat ||
        !payload.exp
      )
        throw new Error('missing claims');
      return {
        id: /** @type {string} */ (payload.sub),
        sessionId: payload.sid,
        termsVersion: payload.tv,
        iat: payload.iat,
        exp: payload.exp,
      };
    } catch {
      throw new DomainError('unauthorized');
    }
  };
}

/**
 * Видача access-токена (IAccessTokenIssuer): HS256, kid поточного секрету, sub, iss, aud, iat,
 * exp = 15 хв (SRS-NFR-SEC-01), sid — сесія,
 * tv — прийнята версія умов (SRS-FUN-82, необов'язковий). iat має дробову частину секунди: токен, виданий у ту
 * саму секунду після анулювання сесій, відрізняється від виданого до нього. Ті самі параметри перевіряє createTokenVerifier.
 * @param {{ JWT_SECRET: string, JWT_KID: string, JWT_ISSUER: string, JWT_AUDIENCE: string }} env
 * @returns {import('../../../core/ports/index.js').IAccessTokenIssuer}
 */
export const createTokenIssuer = (env) => ({
  issue: (userId, sessionId, termsVersion) =>
    jwt.sign(
      { sid: sessionId, ...(termsVersion && { tv: termsVersion }), iat: Date.now() / 1000 },
      env.JWT_SECRET,
      {
        algorithm: 'HS256',
        subject: userId,
        expiresIn: 900,
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        keyid: env.JWT_KID,
      },
    ),
});

/**
 * Підпис і строк токена, далі — чи не анульовано сесію (мітки в Redis, §2.4).
 * @param {ReturnType<typeof createTokenVerifier>} verify
 * @param {Pick<import('../../../core/modules/identity/index.js').AuthService, 'assertSessionActive'>} authService
 * @returns {import('express').RequestHandler}
 */
export const jwtAuth = (verify, authService) => async (req, _res, next) => {
  const [scheme, token] = (req.get('Authorization') ?? '').split(' ');
  const user = verify(scheme === 'Bearer' ? token : undefined);
  await authService.assertSessionActive(user);
  /** @type {any} */ (req).user = user;
  next();
};
