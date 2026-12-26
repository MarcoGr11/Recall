// AuthController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту,
// схеми тіла за docs/api/openapi.yaml (RegisterRequest, LoginRequest, …) і вихідні DTO.
import { z } from 'zod';
import {
  PASSWORD_MAX,
  PASSWORD_MIN,
  passwordLength,
} from '../../../core/modules/identity/index.js';
import { PUBLIC, authenticated } from './access.js';

const email = z.email().max(254);
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Очікується токен з посилання (43 символи)');
const termsVersion = z.string().min(1).max(16);
/** Довжина в символах після NFKC (SRS-NFR-SEC-03); повідомлення без значення пароля. */
const password = (/** @type {number} */ min) =>
  z.string().refine((p) => {
    const n = passwordLength(p);
    return n >= min && n <= PASSWORD_MAX;
  }, `Довжина пароля — від ${min} до ${PASSWORD_MAX} символів`);

const EmailRequest = z.object({ email }).strict();
const EmailTokenRequest = z.object({ token }).strict();
const RefreshRequest = z.object({ refreshToken: token }).strict();

/** @typedef {import('../../../composition/createCore.js').Core} Core */
/** @param {Core} core */
const auth = (core) => core.identity.authService;
const userId = (/** @type {any} */ req) => /** @type {string} */ (req.user.id);

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/auth/register',
    operationId: 'registerUser',
    access: PUBLIC,
    publicLimit: 'register',
    schema: {
      body: z
        .object({
          email,
          password: password(PASSWORD_MIN),
          displayName: z.string().min(1).max(64),
          termsVersion,
        })
        .strict(),
    },
    handler: (core) => async (req, res) => {
      await auth(core).register(req.body);
      res.status(202).end();
    },
  },
  {
    method: 'post',
    path: '/auth/verify-email',
    operationId: 'verifyEmail',
    access: PUBLIC,
    publicLimit: 'tokenConfirm',
    schema: { body: EmailTokenRequest },
    handler: (core) => async (req, res) => {
      await auth(core).verifyEmail(req.body.token);
      res.status(204).end();
    },
  },
  {
    method: 'post',
    path: '/auth/verify-email/resend',
    operationId: 'resendVerificationEmail',
    access: PUBLIC,
    publicLimit: 'emailRequest',
    schema: { body: EmailRequest },
    handler: (core) => async (req, res) => {
      await auth(core).resendVerification(req.body.email);
      res.status(202).end();
    },
  },
  {
    method: 'post',
    path: '/auth/login',
    operationId: 'login',
    access: PUBLIC,
    publicLimit: 'login',
    schema: { body: z.object({ email, password: password(1) }).strict() },
    handler: (core) => async (req, res) => {
      res.json(await auth(core).login(req.body));
    },
  },
  {
    method: 'post',
    path: '/auth/refresh',
    operationId: 'refreshTokens',
    access: PUBLIC,
    publicLimit: 'refresh',
    schema: { body: RefreshRequest },
    handler: (core) => async (req, res) => {
      res.json(await auth(core).refresh(req.body.refreshToken));
    },
  },
  {
    method: 'post',
    path: '/auth/logout',
    operationId: 'logout',
    access: authenticated(),
    skipTerms: true,
    schema: { body: RefreshRequest },
    handler: (core) => async (req, res) => {
      await auth(core).logout(/** @type {any} */ (req).user, req.body.refreshToken);
      res.status(204).end();
    },
  },
  {
    method: 'post',
    path: '/auth/password-reset/request',
    operationId: 'requestPasswordReset',
    access: PUBLIC,
    publicLimit: 'emailRequest',
    schema: { body: EmailRequest },
    handler: (core) => async (req, res) => {
      await auth(core).requestPasswordReset(req.body.email);
      res.status(202).end();
    },
  },
  {
    method: 'post',
    path: '/auth/password-reset/confirm',
    operationId: 'confirmPasswordReset',
    access: PUBLIC,
    publicLimit: 'tokenConfirm',
    schema: { body: z.object({ token, newPassword: password(PASSWORD_MIN) }).strict() },
    handler: (core) => async (req, res) => {
      await auth(core).confirmPasswordReset(req.body);
      res.status(204).end();
    },
  },
  {
    method: 'get',
    path: '/me',
    operationId: 'getMyProfile',
    access: authenticated(),
    skipTerms: true,
    handler: (core) => async (req, res) => {
      res.json(await auth(core).getProfile(userId(req)));
    },
  },
  {
    method: 'put',
    path: '/me/terms-acceptance',
    operationId: 'acceptTerms',
    access: authenticated(),
    skipTerms: true,
    schema: { body: z.object({ termsVersion }).strict() },
    handler: (core) => async (req, res) => {
      res.json(await auth(core).acceptTerms(userId(req), req.body.termsVersion));
    },
  },
];
