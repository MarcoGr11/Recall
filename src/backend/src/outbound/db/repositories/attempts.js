import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IAttemptRepository} IAttemptRepository */

/** @implements {IAttemptRepository} */
export class PgAttemptRepository extends PgRepository {}
