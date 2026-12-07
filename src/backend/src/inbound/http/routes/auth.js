// AuthController (табл. 2.11, табл. 2.16): маршрути з декларацією доступу за x-roles контракту.
import { PUBLIC, authenticated } from './access.js';

/** @type {import('./registry.js').RouteDefinition[]} */
export default [
  {
    method: 'post',
    path: '/auth/register',
    operationId: 'registerUser',
    access: PUBLIC,
    publicLimit: 'register',
  },
  {
    method: 'post',
    path: '/auth/verify-email',
    operationId: 'verifyEmail',
    access: PUBLIC,
    publicLimit: 'tokenConfirm',
  },
  {
    method: 'post',
    path: '/auth/verify-email/resend',
    operationId: 'resendVerificationEmail',
    access: PUBLIC,
    publicLimit: 'emailRequest',
  },
  {
    method: 'post',
    path: '/auth/login',
    operationId: 'login',
    access: PUBLIC,
    publicLimit: 'login',
  },
  {
    method: 'post',
    path: '/auth/refresh',
    operationId: 'refreshTokens',
    access: PUBLIC,
    publicLimit: 'refresh',
  },
  {
    method: 'post',
    path: '/auth/logout',
    operationId: 'logout',
    access: authenticated(),
    skipTerms: true,
  },
  {
    method: 'post',
    path: '/auth/password-reset/request',
    operationId: 'requestPasswordReset',
    access: PUBLIC,
    publicLimit: 'emailRequest',
  },
  {
    method: 'post',
    path: '/auth/password-reset/confirm',
    operationId: 'confirmPasswordReset',
    access: PUBLIC,
    publicLimit: 'tokenConfirm',
  },
  {
    method: 'get',
    path: '/me',
    operationId: 'getMyProfile',
    access: authenticated(),
    skipTerms: true,
  },
  {
    method: 'put',
    path: '/me/terms-acceptance',
    operationId: 'acceptTerms',
    access: authenticated(),
    skipTerms: true,
  },
];
