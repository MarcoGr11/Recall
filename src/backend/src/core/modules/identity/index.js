// Модуль identity (табл. 2.2): AuthService. Таблиці: users, email_verification_tokens,
// password_reset_tokens, refresh_tokens.
export { AuthService } from './authService.js';
export { hashPassword, PASSWORD_MAX, PASSWORD_MIN, passwordLength } from './passwords.js';
export { TERMS_VERSION } from './rules.js';
