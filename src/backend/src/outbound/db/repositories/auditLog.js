import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IAuditLogRepository} IAuditLogRepository */

/** @implements {IAuditLogRepository} */
export class PgAuditLogRepository extends PgRepository {
  /** @type {IAuditLogRepository['record']} */
  async record({ actorId, action, entity, entityId, meta }) {
    await this.tx
      .executor()
      .insertInto('audit_log')
      .values({ actor_id: actorId, action, entity, entity_id: entityId, meta: meta ?? null })
      .execute();
  }
}
