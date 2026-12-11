// PgAntiCheatEventRepository: attempt_events і агрегати attempts.exit_count, away_ms
// (SRS-FUN-37…39).
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IAntiCheatEventRepository} IAntiCheatEventRepository */

/** @implements {IAntiCheatEventRepository} */
export class PgAntiCheatEventRepository extends PgRepository {
  /**
   * Події mock_test; повторна доставка за client_event_id не створює запису (SRS-FUN-38).
   * Агрегат спроби перераховується з усіх подій: він зберігається після видалення подій за
   * строком (SRS-FUN-49).
   * @type {IAntiCheatEventRepository['insertEvents']}
   */
  async insertEvents(attemptId, events) {
    const db = this.tx.executor();
    const inserted = await db
      .insertInto('attempt_events')
      .values(
        events.map((e) => ({
          attempt_id: attemptId,
          client_event_id: e.clientEventId,
          type: e.type,
          occurred_at: e.occurredAt,
          duration_ms: e.durationMs ?? null,
        })),
      )
      .onConflict((oc) => oc.columns(['attempt_id', 'client_event_id']).doNothing())
      .returning(['type', 'occurred_at', 'duration_ms'])
      .execute();
    await sql`
      UPDATE attempts SET
        exit_count = least(32767, (SELECT count(*) FROM attempt_events
                                   WHERE attempt_id = ${attemptId} AND type = 'app_background')),
        away_ms = least(2147483647, (SELECT coalesce(sum(duration_ms), 0) FROM attempt_events
                                     WHERE attempt_id = ${attemptId}))
      WHERE id = ${attemptId}
    `.execute(db);
    return /** @type {any} */ (inserted);
  }

  /**
   * Накопичувальні значення daily_plan і practice: більше з наявного і отриманого (SRS-FUN-39).
   * @type {IAntiCheatEventRepository['raiseTotals']}
   */
  async raiseTotals(attemptId, { exitCount, awayMs }) {
    await this.tx
      .executor()
      .updateTable('attempts')
      .set({
        exit_count: sql`greatest(exit_count, ${exitCount})`,
        away_ms: sql`greatest(away_ms, ${awayMs})`,
      })
      .where('id', '=', attemptId)
      .execute();
  }

  /**
   * Строк зберігання (SRS-FUN-49): події спроб mock_test курсів, у яких остання дата
   * контрольного заходу + 90 днів < today; агрегати спроб зберігаються.
   * @type {IAntiCheatEventRepository['purgeExpired']}
   */
  async purgeExpired(today) {
    const r = await sql`
      DELETE FROM attempt_events e USING attempts a
      WHERE e.attempt_id = a.id AND a.mode = 'mock_test'
        AND (SELECT max(event_date) FROM control_events WHERE course_id = a.course_id)
            + 90 < ${today}::date`.execute(this.tx.executor());
    return Number(r.numAffectedRows ?? 0);
  }
}
