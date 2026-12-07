// Токени модуля identity: одноразові токени листів і refresh-токени (SRS-NFR-SEC-02).
import { createHash, randomBytes } from 'node:crypto';

/** @param {string} s */
export const sha256 = (s) => createHash('sha256').update(s).digest();

/** Одноразовий або refresh-токен: 32 випадкові байти base64url (43 символи) і його SHA-256. */
export function newToken() {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256(token) };
}
