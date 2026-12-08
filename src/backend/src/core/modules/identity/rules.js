// Правила модуля identity (§2.4 «Автентифікація і сесії»): версія умов, строки дії токенів,
// домен пошти, подання профілю.

/** Поточна версія умов використання і політики обробки ПД (SRS-FUN-82); нова версія — реліз. */
export const TERMS_VERSION = '2026-11';

const MIN = 60_000;
export const VERIFICATION_TTL = 24 * 60 * MIN; // SRS-FUN-01
export const RESET_TTL = 30 * MIN; // SRS-FUN-55
export const REFRESH_TTL = 30 * 24 * 60 * MIN; // SRS-NFR-SEC-01: від входу, ротація не подовжує

/** Домен після останнього `@`, без урахування регістру. @param {string} email */
export const domainOf = (email) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

/** @param {import('../../ports/index.js').UserRow} u */
export const toProfile = (u) => ({
  id: u.id,
  email: u.email,
  displayName: u.display_name,
  emailVerified: u.email_verified_at !== null,
  termsVersion: u.terms_version,
  termsAcceptedAt: u.terms_accepted_at.toISOString(),
  currentTermsVersion: TERMS_VERSION,
  createdAt: u.created_at.toISOString(),
});
