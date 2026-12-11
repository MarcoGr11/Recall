// ContentAuditLog (табл. 2.11): журнал дій з курсом, складом курсу і контентом (SRS-FUN-12).

/**
 * @typedef {object} AuditEntry
 * @property {string} actorId
 * @property {'create' | 'update' | 'delete' | 'revoke' | 'leave' | 'transfer_ownership' | 'archive'
 *   | 'unarchive' | 'retire' | 'approve' | 'reject' | 'confirm' | 'upload' | 'publish'} action
 * @property {'course' | 'member' | 'invite_code' | 'topic' | 'control_event' | 'question'
 *   | 'lecture_material' | 'mastery' | 'source_test' | 'mock_test'} entity
 * @property {string} entityId для member — ідентифікатор користувача, курс — у meta
 * @property {Record<string, unknown>} [meta]
 */

export class ContentAuditLog {
  /** @param {{ auditLogRepository: import('../../ports/index.js').IAuditLogRepository }} deps */
  constructor(deps) {
    this.deps = deps;
  }

  /** Запис у тій самій транзакції, що й дія. @param {AuditEntry} entry */
  record(entry) {
    return this.deps.auditLogRepository.record(entry);
  }
}
