import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IGenerationJobRepository} IGenerationJobRepository */

/** @implements {IGenerationJobRepository} */
export class PgGenerationJobRepository extends PgRepository {}
