// PgReviewStateRepository: review_states (§2.7, §2.8.1 кроки 6.3 і 6.8).
import { sql } from 'kysely';
import { PgRepository } from './base.js';

/** @typedef {import('../../../core/ports/index.js').IReviewStateRepository} IReviewStateRepository */

/** @implements {IReviewStateRepository} */
export class PgReviewStateRepository extends PgRepository {
  /** SELECT … FOR UPDATE станів тем користувача. @type {IReviewStateRepository['lock']} */
  async lock(userId, topicIds, forUpdate = true) {
    const query = this.tx
      .executor()
      .selectFrom('review_states')
      .select([
        'topic_id',
        'ef',
        'interval_days',
        'repetitions',
        sql`to_char(next_review, 'YYYY-MM-DD')`.as('next_review'),
        sql`to_char(reviewed_on, 'YYYY-MM-DD')`.as('reviewed_on'),
      ])
      .where('user_id', '=', userId)
      .where('topic_id', 'in', topicIds)
      .orderBy('topic_id');
    const rows = await (forUpdate ? query.forUpdate() : query).execute();
    return rows.map((r) => ({
      topicId: r.topic_id,
      ef: Number(r.ef),
      intervalDays: r.interval_days,
      repetitions: r.repetitions,
      nextReview: /** @type {string} */ (r.next_review),
      reviewedOn: /** @type {string} */ (r.reviewed_on),
    }));
  }

  /** @type {IReviewStateRepository['upsert']} */
  async upsert(userId, topicId, s) {
    const values = {
      ef: s.ef,
      interval_days: s.intervalDays,
      repetitions: s.repetitions,
      next_review: s.nextReview,
      last_quality: s.lastQuality,
      reviewed_on: s.reviewedOn,
      updated_at: new Date(),
    };
    await this.tx
      .executor()
      .insertInto('review_states')
      .values({ user_id: userId, topic_id: topicId, ...values })
      .onConflict((oc) => oc.columns(['user_id', 'topic_id']).doUpdateSet(values))
      .execute();
  }
}
