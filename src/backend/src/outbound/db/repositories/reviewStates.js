import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IReviewStateRepository} IReviewStateRepository */

/** @implements {IReviewStateRepository} */
export class PgReviewStateRepository extends PgRepository {}
