// Правила питань модуля generation: правильні варіанти за типом (§2.7.1, SRS-FUN-56), межі
// редагування схваленого питання (SRS-FUN-63), подання питання для owner і co_instructor.
import { DUPLICATE_THRESHOLD, jaccard } from '../../domain/jaccard.js';

/**
 * single — рівно один правильний варіант, multi — щонайменше один; інакше текст помилки.
 * @param {import('../../ports/index.js').QuestionType} type
 * @param {{ isCorrect: boolean }[]} options
 * @returns {string | null}
 */
export function optionsError(type, options) {
  const correct = options.filter((o) => o.isCorrect).length;
  if (type === 'single' && correct !== 1)
    return 'Для типу single потрібен рівно один правильний варіант.';
  if (type === 'multi' && correct < 1)
    return 'Для типу multi потрібен щонайменше один правильний варіант.';
  return null;
}

/**
 * Схвалене питання: дозволено змінювати лише stem, explanation і тексти варіантів — без зміни
 * теми, типу, кількості і правильності варіантів (SRS-FUN-63).
 * @param {import('../../ports/index.js').QuestionRow} q
 * @param {{ topicId?: string, type?: string, options?: { isCorrect: boolean }[] }} patch
 */
export const isTextOnlyChange = (q, { topicId, type, options }) =>
  (topicId === undefined || topicId === q.topic_id) &&
  (type === undefined || type === q.type) &&
  (options === undefined ||
    (options.length === q.options.length &&
      options.every((o, i) => o.isCorrect === q.options[i].is_correct)));

/**
 * Тексти варіантів схваленого питання (SRS-FUN-63, BR-07): перестановка або суттєва зміна
 * (J до попереднього тексту цього варіанта < 0,8) може змінити правильну відповідь — така зміна
 * лише через вилучення і нове питання.
 * @param {{ text: string }[]} before @param {{ text: string }[]} after тієї самої довжини
 */
export const optionTextErrors = (before, after) =>
  after.flatMap(({ text }, i) => {
    if (text === before[i].text) return [];
    const pointer = `/options/${i}/text`;
    if (before.some((o) => o.text === text))
      return [{ pointer, detail: 'Порядок варіантів схваленого питання не змінюється' }];
    return jaccard(before[i].text, text) < DUPLICATE_THRESHOLD
      ? [{ pointer, detail: 'Текст варіанта змінено суттєво: вилучіть питання і створіть нове' }]
      : [];
  });

/**
 * @param {import('../../ports/index.js').QuestionRow} q
 * @param {string | null} [duplicateOfId] лише у відповіді на створення (SRS-FUN-78)
 */
export const toQuestion = (q, duplicateOfId) => ({
  id: q.id,
  topicId: q.topic_id,
  type: q.type,
  status: q.status,
  source: q.source,
  stem: q.stem,
  explanation: q.explanation,
  options: q.options.map((o) => ({
    id: o.id,
    text: o.text,
    isCorrect: o.is_correct,
    position: o.position,
  })),
  version: q.version,
  generationJobId: q.generation_job_id,
  rejectReason: q.reject_reason,
  replacesQuestionId: q.replaces_question_id,
  ...(duplicateOfId !== undefined && { duplicateOfId }),
  createdAt: q.created_at.toISOString(),
});

/** @param {import('../../ports/index.js').GenerationJobRow} j */
export const toGenerationJob = (j) => ({
  id: j.id,
  courseId: j.course_id,
  type: j.type,
  status: j.status,
  generationNo: j.generation_no,
  questionCount: j.question_count,
  batchNo: j.batch_no,
  attemptsMade: j.attempts_made,
  error: j.error,
  draftsCount: j.drafts_count,
  createdAt: j.created_at.toISOString(),
  startedAt: j.started_at?.toISOString() ?? null,
  finishedAt: j.finished_at?.toISOString() ?? null,
});

/** 00:00 UTC поточної доби і наступної (SRS-NFR-COST-02). @param {Date} now */
export function utcDay(now) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start, next: new Date(start.getTime() + 86_400_000) };
}
