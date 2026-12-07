import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IAntiCheatEventRepository} IAntiCheatEventRepository */

/** @implements {IAntiCheatEventRepository} */
export class PgAntiCheatEventRepository extends PgRepository {}
