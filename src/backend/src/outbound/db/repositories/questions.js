import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IQuestionReadRepository} IQuestionReadRepository */
/** @typedef {import('../../../core/ports/index.js').IQuestionWriteRepository} IQuestionWriteRepository */

/** @implements {IQuestionReadRepository} */
export class PgQuestionReadRepository extends PgRepository {}
/** @implements {IQuestionWriteRepository} */
export class PgQuestionWriteRepository extends PgRepository {}
