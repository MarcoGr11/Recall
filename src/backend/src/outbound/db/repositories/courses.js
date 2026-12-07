import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').ICourseRepository} ICourseRepository */

/** @implements {ICourseRepository} */
export class PgCourseRepository extends PgRepository {}
