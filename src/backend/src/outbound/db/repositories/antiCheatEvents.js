// PgAntiCheatEventRepository: attempt_events і агрегати attempts.exit_count, away_ms
// (SRS-FUN-37…39).
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IAntiCheatEventRepository} IAntiCheatEventRepository */

/** @implements {IAntiCheatEventRepository} */
export class PgAntiCheatEventRepository extends PgRepository {
  /**
   * Кількість збережених подій спроби і ті з ids, що вже збережені (SRS-FUN-38).
   * @type {IAntiCheatEventRepository['findKnown']}
   */
  async findKnown(attemptId, ids) {
    const row = await this.tx
      .executor()
      .selectFrom('attempt_events')
      .select([
        sql`count(*)::int`.as('stored'),
        sql`coalesce(array_agg(client_event_id::text)
          FILTER (WHERE client_event_id = ANY(${ids}::uuid[])), '{}')`.as('known'),
      ])
      .where('attempt_id', '=', attemptId)
      .executeTakeFirstOrThrow();
    return /** @type {any} */ (row);
  }

  /** @type {IAntiCheatEventRepository['insertEvents']} */
  async insertEvents(attemptId, events) {
    if (!events.length) return [];
    const inserted = await this.tx
      .executor()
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
      .returning(['type', 'occurred_at', 'duration_ms'])
      .execute();
    return /** @type {any} */ (inserted);
  }

  /**
   * Агрегат mock_test зростає на нові події, також на незбережені понад межу, і не залежить від
   * видалення подій за строком (SRS-FUN-39, SRS-FUN-49). Насичення — на межі типу стовпця.
   * @type {IAntiCheatEventRepository['addTotals']}
   */
  async addTotals(attemptId, { exitCount, awayMs }) {
    await this.tx
      .executor()
      .updateTable('attempts')
      .set({
        exit_count: sql`least(32767, exit_count + ${exitCount}::int)`,
        away_ms: sql`least(2147483647, away_ms + ${awayMs}::bigint)`,
      })
      .where('id', '=', attemptId)
      .execute();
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
