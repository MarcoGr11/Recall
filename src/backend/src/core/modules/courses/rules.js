// Правила модуля courses: коди запрошення (SRS-FUN-04, SRS-FUN-05), завершеність курсу
// (SRS-FUN-58), порядок тем (SRS-FUN-07), подання курсу, учасника, коду, теми і заходу в API.
import { randomInt } from 'node:crypto';
import { DomainError } from '../../errors/index.js';

/** 32 символи без тих, що плутаються (I, O, 0, 1); CHECK invite_codes.code (§2.7.1). */
export const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const INVITE_CODE_LENGTH = 8;

/** Криптографічно випадковий код: 32⁸ ≈ 1,1·10¹² варіантів. */
export const generateInviteCode = () =>
  Array.from({ length: INVITE_CODE_LENGTH }, () => INVITE_ALPHABET[randomInt(32)]).join('');

const DAY = 86_400_000;
/** Строк дії коду в днях: за замовчуванням і найбільший (SRS-FUN-04, GAP-29). */
export const INVITE_DAYS = Object.freeze({
  student: { default: 7, max: 30 },
  co_instructor: { default: 2, max: 2 },
});

/**
 * Час завершення дії коду; для co_instructor понад 2 дні → 400 (контракт InviteCodeCreate).
 * @param {'student' | 'co_instructor'} role @param {number | undefined} days @param {Date} now
 */
export function inviteExpiry(role, days, now) {
  const { default: byDefault, max } = INVITE_DAYS[role];
  const n = days ?? byDefault;
  if (n > max)
    throw new DomainError('validation-error', {
      errors: [{ pointer: '/expiresInDays', detail: `Для ролі ${role} — не більше ${max} днів` }],
    });
  return new Date(now.getTime() + n * DAY);
}

/**
 * Код чинний: не відкликаний, строк не минув, одноразовий код co_instructor не використано.
 * @param {Pick<import('../../ports/index.js').InviteCodeRow, 'role' | 'expires_at' | 'revoked_at' | 'used_at'>} c
 * @param {Date} now
 */
export const isInviteUsable = (c, now) =>
  c.revoked_at === null &&
  c.expires_at.getTime() > now.getTime() &&
  !(c.role === 'co_instructor' && c.used_at !== null);

const KYIV_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Kyiv',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
/** Сьогоднішня дата за Europe/Kyiv у форматі YYYY-MM-DD. @param {Date} now */
export const kyivToday = (now) => KYIV_DATE.format(now);

/**
 * SRS-FUN-58: курс завершений := є ≥ 1 контрольний захід AND дати всіх заходів < сьогодні.
 * @param {{ eventCount: number, lastEventDate: string | null }} events @param {string} today YYYY-MM-DD
 */
export const isCourseCompleted = ({ eventCount, lastEventDate }, today) =>
  eventCount > 0 && lastEventDate !== null && lastEventDate < today;

/** @param {import('../../ports/index.js').MyCourseRow} r @param {string} today */
export const toCourse = (r, today) => ({
  id: r.id,
  title: r.title,
  myRole: r.role,
  completed: isCourseCompleted(
    { eventCount: r.event_count, lastEventDate: r.last_event_date },
    today,
  ),
  createdAt: r.created_at.toISOString(),
});

/** Пошта — для owner і co_instructor (SRS-FUN-76): операцію викликають лише ці ролі. */
export const toMember = (/** @type {import('../../ports/index.js').MemberRow} */ m) => ({
  userId: m.user_id,
  displayName: m.display_name,
  email: m.email,
  role: m.role,
  joinedAt: m.joined_at.toISOString(),
});

export const toInviteCode = (/** @type {import('../../ports/index.js').InviteCodeRow} */ c) => ({
  id: c.id,
  code: c.code,
  role: c.role,
  expiresAt: c.expires_at.toISOString(),
  revokedAt: c.revoked_at?.toISOString() ?? null,
  usedAt: c.used_at?.toISOString() ?? null,
  createdAt: c.created_at.toISOString(),
});

/** Найбільша кількість тем курсу (TopicList.maxItems, Topic.position ≤ 500). */
export const MAX_TOPICS = 500;

/**
 * Новий порядок тем: тема стає на позицію position (1…n), решта зсуваються; позиція понад n —
 * у кінець переліку. Перелік лишається щільним 1…n (рішення автора 08.12.2026).
 * @param {string[]} ids ідентифікатори за поточним position @param {string} id
 * @param {number | undefined} position
 */
export function placeTopic(ids, id, position) {
  const rest = ids.filter((x) => x !== id);
  const at = Math.min(position ?? rest.length + 1, rest.length + 1) - 1;
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

export const toTopic = (/** @type {import('../../ports/index.js').TopicRow} */ t) => ({
  id: t.id,
  title: t.title,
  position: t.position,
  archivedAt: t.archived_at?.toISOString() ?? null,
});

export const toControlEvent = (
  /** @type {import('../../ports/index.js').ControlEventRow} */ e,
) => ({
  id: e.id,
  type: e.type,
  title: e.title,
  eventDate: e.event_date,
  topicIds: e.topic_ids,
});

/** @template T @param {{ items: T[], total: number }} r @param {{ page: number, limit: number }} p */
export const toPage = (r, p) => ({ items: r.items, page: p.page, limit: p.limit, total: r.total });

/** @param {import('../../ports/index.js').LectureMaterialRow} m */
export const toLectureMaterial = (m) => ({
  id: m.id,
  topicId: m.topic_id,
  fileName: m.original_name,
  sizeBytes: m.size_bytes,
  pageCount: m.page_count,
  textTokens: m.text_tokens,
  uploadedAt: m.created_at.toISOString(),
});

/**
 * Метадані зразка без вмісту файлу (SRS-FUN-11).
 * @param {import('../../ports/index.js').SourceTestRow} t
 */
export const toSourceTest = (t) => ({
  id: t.id,
  controlEventId: t.control_event_id,
  timeLimitMinutes: t.time_limit_minutes,
  pageCount: t.page_count,
  structure: t.structure.map((x) => ({
    topicId: x.topic_id,
    questionType: x.question_type,
    questionCount: x.question_count,
  })),
  uploadedAt: t.created_at.toISOString(),
});

/** Обмеження вилученого тексту PDF (SRS-FUN-51). */
export const PDF_LIMITS = Object.freeze({ pages: 60, tokens: 40_000 });
