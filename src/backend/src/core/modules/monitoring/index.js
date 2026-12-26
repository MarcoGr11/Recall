// Модуль monitoring (табл. 2.2): MasteryService, AntiCheatEventService, ProgressPublisher.
import { EventEmitter } from 'node:events';
import { mastery } from '../../domain/mastery.js';
import { DomainError } from '../../errors/index.js';
import { isCourseCompleted, kyivToday, toTopic } from '../courses/index.js';

/**
 * Шина доменних подій у межах процесу (Observer, §2.1.2): emit — лише після COMMIT,
 * доставка best-effort.
 */
export class ProgressPublisher extends EventEmitter {}

/** Засвоєння «студент × тема», підтвердження і відкликання (SRS-FUN-46, 47, 60, 68). */
export class MasteryService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('../../ports/index.js').ICourseRepository} deps.courseRepository
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../courses/contentAuditLog.js').ContentAuditLog} deps.contentAuditLog
   */
  constructor(deps) {
    this.deps = deps;
  }

  /** Прогрес студента для дерева знань (SRS-FUN-60, SRS-FUN-61). @param {string} userId */
  async listMyTopics(userId) {
    const today = kyivToday(new Date());
    const rows = await this.deps.attemptRepository.listStudentTopics(userId);
    return {
      items: rows.map((r) => ({
        courseId: r.course_id,
        courseTitle: r.course_title,
        courseCompleted: isCourseCompleted(
          { eventCount: r.event_count, lastEventDate: r.last_event_date },
          today,
        ),
        topicId: r.topic_id,
        topicTitle: r.topic_title,
        position: r.position,
        mastery: mastery(r.recent),
        answered: r.answered,
        nextReview: r.next_review,
        confirmedAt: r.confirmed_at?.toISOString() ?? null,
      })),
    };
  }

  /**
   * Теплова карта (SRS-FUN-46, SRS-FUN-58, SRS-FUN-76): студенти курсу × усі теми, зокрема
   * архівні (archivedAt); пошта — бо операцію викликають лише owner і co_instructor.
   * Кількість запитів не залежить від кількості студентів.
   * @param {string} userId @param {string} courseId
   * @param {import('../../ports/index.js').PageRequest} page
   */
  async heatmap(userId, courseId, page) {
    const [completed, topics, { total, rows }] = await Promise.all([
      this.#completed(userId, courseId),
      this.deps.courseRepository.listTopics(courseId, true),
      this.deps.attemptRepository.heatmap(courseId, page),
    ]);
    /** @type {Map<string, any>} */
    const byStudent = new Map();
    for (const r of rows) {
      let row = byStudent.get(r.user_id);
      if (!row)
        byStudent.set(
          r.user_id,
          (row = {
            userId: r.user_id,
            displayName: r.display_name,
            email: r.email,
            lastActivityAt: r.last_activity_at?.toISOString() ?? null,
            cells: [],
          }),
        );
      if (r.topic_id)
        row.cells.push({
          topicId: r.topic_id,
          mastery: mastery(r.recent),
          answered: r.answered,
          confirmed: r.confirmed,
        });
    }
    return {
      completed,
      topics: topics.map(toTopic),
      items: [...byStudent.values()],
      page: page.page,
      limit: page.limit,
      total,
    };
  }

  /**
   * Експорт CSV (SRS-FUN-74): UTF-8 з BOM, кома, рядок на студента, засвоєння кожної
   * неархівної теми; значення, що починаються з символу формули (=, +, -, U+0040), екрануються апострофом (CSV
   * injection, OWASP). Сторінки по 100 студентів — запити не залежать від студента.
   * @param {string} userId @param {string} courseId
   */
  async exportHeatmap(userId, courseId) {
    const first = await this.heatmap(userId, courseId, { page: 1, limit: 100 });
    const items = [...first.items];
    for (let page = 2; items.length < first.total; page++) {
      const next = await this.heatmap(userId, courseId, { page, limit: 100 });
      if (!next.items.length) break;
      items.push(...next.items);
    }
    const topics = first.topics.filter((t) => !t.archivedAt);
    const lines = [
      ['displayName', 'email', 'lastActivityAt', ...topics.map((t) => t.title)],
      ...items.map((r) => {
        const byTopic = new Map(r.cells.map((/** @type {any} */ c) => [c.topicId, c.mastery]));
        return [
          r.displayName,
          r.email,
          r.lastActivityAt ?? '',
          ...topics.map((t) => byTopic.get(t.id) ?? ''),
        ];
      }),
    ];
    return '\uFEFF' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /**
   * Підтвердження засвоєння (SRS-FUN-47): 201 — створено, 200 — уже було (без запису в
   * журналі); не student курсу або тема іншого курсу → 404; завершений курс → 409.
   * @param {string} actorId @param {string} courseId @param {string} studentId @param {string} topicId
   * @returns {Promise<{ created: boolean, confirmation: object }>}
   */
  confirm(actorId, courseId, studentId, topicId) {
    return this.deps.transactionManager.run(async () => {
      await this.#target(actorId, courseId, studentId, topicId);
      const repo = this.deps.attemptRepository;
      const inserted = await repo.insertConfirmation({
        userId: studentId,
        topicId,
        confirmedBy: actorId,
      });
      if (inserted)
        await this.deps.contentAuditLog.record({
          actorId,
          action: 'confirm',
          entity: 'mastery',
          entityId: studentId,
          meta: { courseId, topicId },
        });
      const row = inserted ?? (await repo.findConfirmation(studentId, topicId));
      return { created: Boolean(inserted), confirmation: toConfirmation(/** @type {any} */ (row)) };
    });
  }

  /**
   * Відкликання (SRS-FUN-68): відсутнє підтвердження → 404; завершений курс → 409.
   * @param {string} actorId @param {string} courseId @param {string} studentId @param {string} topicId
   */
  revoke(actorId, courseId, studentId, topicId) {
    return this.deps.transactionManager.run(async () => {
      await this.#target(actorId, courseId, studentId, topicId);
      if (!(await this.deps.attemptRepository.deleteConfirmation(studentId, topicId)))
        throw new DomainError('not-found');
      await this.deps.contentAuditLog.record({
        actorId,
        action: 'revoke',
        entity: 'mastery',
        entityId: studentId,
        meta: { courseId, topicId },
      });
    });
  }

  /** @param {string} actorId @param {string} courseId @param {string} studentId @param {string} topicId */
  async #target(actorId, courseId, studentId, topicId) {
    const courses = this.deps.courseRepository;
    const [role, topics] = await Promise.all([
      courses.memberRole(courseId, studentId),
      courses.findTopics(courseId, [topicId]),
    ]);
    if (role !== 'student' || topics.length === 0) throw new DomainError('not-found');
    if (await this.#completed(actorId, courseId)) throw new DomainError('course-completed');
  }

  /** @param {string} userId @param {string} courseId */
  async #completed(userId, courseId) {
    const c = await this.deps.courseRepository.findForUser(courseId, userId);
    if (!c) throw new DomainError('not-found');
    return isCourseCompleted(
      { eventCount: c.event_count, lastEventDate: c.last_event_date },
      kyivToday(new Date()),
    );
  }
}

/** @param {unknown} v */
function csvCell(v) {
  let t = String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\r\n']/.test(t) ? `"${t.replaceAll('"', '""')}"` : t;
}

const toConfirmation = (
  /** @type {import('../../ports/index.js').MasteryConfirmationRow} */ r,
) => ({
  userId: r.user_id,
  topicId: r.topic_id,
  confirmedBy: r.confirmed_by,
  confirmedAt: r.confirmed_at.toISOString(),
});

/**
 * Найбільше збережених подій на спробу mock_test (SRS-FUN-38, SRS-NFR-SEC-08; рішення автора
 * 26.12.2026). Понад межу зростають лише exit_count і away_ms.
 */
export const MAX_ATTEMPT_EVENTS = 2000;

/** Події антисписування і агрегати exit_count, away_ms (SRS-FUN-37…39, 41). */
export class AntiCheatEventService {
  /**
   * @param {object} deps
   * @param {import('../../ports/index.js').ITransactionManager} deps.transactionManager
   * @param {import('../../ports/index.js').IAttemptRepository} deps.attemptRepository
   * @param {import('../../ports/index.js').IAntiCheatEventRepository} deps.antiCheatEventRepository
   * @param {ProgressPublisher} deps.progressPublisher
   */
  constructor(deps) {
    this.deps = deps;
  }

  /**
   * mock_test — окремі події з дедуплікацією за clientEventId; daily_plan і practice — лише
   * накопичувальні totals (GAP-40). Поле, що не відповідає режиму, → 400; завершена спроба → 409.
   * Після MAX_ATTEMPT_EVENTS нові події лише враховуються в агрегаті (notStored), відповідь — 200,
   * щоб клієнт не повторював буфер. Блокування рядка спроби серіалізує паралельні пакети.
   * @param {string} userId @param {string} attemptId
   * @param {{ events?: { clientEventId: string, type: string, occurredAt: string,
   *   durationMs?: number | null }[], totals?: { exitCount: number, awayMs: number } }} batch
   */
  async record(userId, attemptId, { events, totals }) {
    const result = await this.deps.transactionManager.run(async () => {
      const a = await this.deps.attemptRepository.lockOwned(attemptId, userId);
      if (!a) throw new DomainError('not-found');
      const mock = a.mode === 'mock_test';
      const wrong = mock ? totals && '/totals' : events && '/events';
      if (wrong)
        throw new DomainError('validation-error', {
          errors: [
            {
              pointer: wrong,
              detail: mock
                ? 'Для mock_test передаються окремі події'
                : 'Для daily_plan і practice передаються лише totals',
            },
          ],
        });
      if (a.status !== 'in_progress') throw new DomainError('attempt-finished');
      if (!mock) {
        await this.deps.antiCheatEventRepository.raiseTotals(a.id, /** @type {any} */ (totals));
        return { accepted: 0, duplicates: 0, notStored: 0, added: null };
      }
      const list = /** @type {NonNullable<typeof events>} */ (events);
      const repo = this.deps.antiCheatEventRepository;
      // Нижній регістр — як PostgreSQL повертає uuid; повтор у межах пакета — теж дублікат.
      const unique = new Map(list.map((e) => [e.clientEventId.toLowerCase(), e]));
      const { stored, known } = await repo.findKnown(a.id, [...unique.keys()]);
      for (const id of known) unique.delete(id);
      const fresh = [...unique.values()];
      const free = Math.max(0, MAX_ATTEMPT_EVENTS - stored);
      const added = await repo.insertEvents(a.id, fresh.slice(0, free));
      await repo.addTotals(a.id, {
        exitCount: fresh.filter((e) => e.type === 'app_background').length,
        awayMs: fresh.reduce((sum, e) => sum + (e.durationMs ?? 0), 0),
      });
      return {
        accepted: added.length,
        duplicates: list.length - fresh.length,
        notStored: fresh.length - added.length,
        added,
      };
    });
    // Збережені події mock_test — у панель викладача поштучно (SRS-FUN-43, рішення 11.12.2026);
    // понад межу — лише оновлений агрегат.
    this.deps.progressPublisher.emit('attempt.events', {
      attemptId,
      ...(result.added && {
        events: result.added.map((e) => ({
          type: e.type,
          occurredAt: e.occurred_at.toISOString(),
          durationMs: e.duration_ms,
        })),
      }),
    });
    const { accepted, duplicates, notStored } = result;
    return { accepted, duplicates, notStored };
  }

  /**
   * Строк зберігання подій mock_test — 90 днів після останнього заходу курсу (SRS-FUN-49).
   * @param {Date} [now]
   */
  purgeExpired(now = new Date()) {
    return this.deps.antiCheatEventRepository.purgeExpired(kyivToday(now));
  }

  /**
   * Знімок активних спроб курсу (SRS-FUN-71): панель, відкрита посеред спроб, отримує стан до
   * подій SRS-FUN-43. Пошта — лише для owner і co_instructor (SRS-FUN-76).
   * @param {string} courseId
   */
  async listLive(courseId) {
    const rows = await this.deps.attemptRepository.listLive(courseId, new Date());
    return {
      items: rows.map((r) => ({
        attemptId: r.attempt_id,
        userId: r.user_id,
        displayName: r.display_name,
        email: r.email,
        mode: r.mode,
        startedAt: r.started_at.toISOString(),
        deadlineAt: r.deadline_at.toISOString(),
        answered: r.answered,
        correct: r.correct,
        exitCount: r.exit_count,
        awayMs: r.away_ms,
        eventLimitReached: r.event_count >= MAX_ATTEMPT_EVENTS,
      })),
    };
  }

  /**
   * Зафіксований стан спроби для подій кімнат курсів (читається після COMMIT).
   * @param {string} attemptId
   */
  async liveState(attemptId) {
    const s = await this.deps.attemptRepository.liveState(attemptId);
    return s && { ...s, event_limit_reached: s.event_count >= MAX_ATTEMPT_EVENTS };
  }
}
