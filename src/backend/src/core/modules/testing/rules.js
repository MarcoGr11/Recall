// Правила модуля testing: ліміт часу спроби (SRS-FUN-15), рандомізація (SRS-FUN-13), подання
// спроби і результату в API без ознаки правильності до завершення (SRS-FUN-14, SRS-FUN-62).

/** Ліміт часу daily_plan і practice: 2 хв на питання, не більше 60 хв (SRS-FUN-15). */
export const deadlineFor = (/** @type {Date} */ startedAt, /** @type {number} */ n) =>
  new Date(startedAt.getTime() + Math.min(2 * n, 60) * 60_000);

/** Fisher–Yates; новий масив. @template T @param {T[]} items @returns {T[]} */
export function shuffle(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Рівність множин: порядок і дублікати не враховуються. @param {string[]} a @param {string[]} b */
export function sameSet(a, b) {
  const [sa, sb] = [new Set(a), new Set(b)];
  return sa.size === sb.size && a.every((x) => sb.has(x));
}

/**
 * Результат зі збереженого знімка; розбір питань — лише для daily_plan і practice (SRS-FUN-62).
 * @param {import('../../ports/index.js').AttemptRow} a
 * @param {import('../../ports/index.js').StoredAttemptResult} result
 * @param {import('../../ports/index.js').AttemptQuestionRow[]} questions
 */
export const toResult = (a, { correctCount, totalQuestions, topics }, questions) => ({
  // Порядок полів — як у контракті: jsonb не зберігає порядок ключів знімка.
  correctCount,
  totalQuestions,
  topics: topics.map((t) => ({
    topicId: t.topicId,
    correct: t.correct,
    total: t.total,
    quality: t.quality,
    scheduleUpdated: t.scheduleUpdated,
    ef: t.ef,
    intervalDays: t.intervalDays,
    repetitions: t.repetitions,
    nextReview: t.nextReview,
  })),
  ...(a.mode !== 'mock_test' && {
    review: questions.map((q) => ({
      questionId: q.id,
      selectedOptionIds: q.answer?.option_ids ?? [],
      correctOptionIds: q.options.filter((o) => o.is_correct).map((o) => o.id),
      explanation: q.explanation,
    })),
  }),
});

/**
 * @param {import('../../ports/index.js').AttemptRow} a
 * @param {import('../../ports/index.js').AttemptQuestionRow[]} questions
 */
export const toAttempt = (a, questions) => ({
  id: a.id,
  mode: a.mode,
  status: a.status,
  courseId: a.course_id,
  controlEventId: a.control_event_id,
  startedAt: a.started_at.toISOString(),
  deadlineAt: a.deadline_at.toISOString(),
  finishedAt: a.finished_at?.toISOString() ?? null,
  questions: questions.map((q) => ({
    questionId: q.id,
    topicId: q.topic_id,
    position: q.position,
    type: q.type,
    stem: q.stem,
    options: q.options.map((o) => ({ id: o.id, text: o.text })),
  })),
  answers: questions.flatMap((q) =>
    q.answer
      ? [
          {
            questionId: q.id,
            optionIds: q.answer.option_ids,
            answeredAt: q.answer.answered_at.toISOString(),
          },
        ]
      : [],
  ),
  ...(a.result && { result: toResult(a, a.result, questions) }),
});

/**
 * Вибір питань пробного тесту (SRS-FUN-36): для кожної комбінації «тема × тип» структури —
 * спершу ще не видані студенту, далі давніше видані; рівні — у випадковому порядку (shuffle
 * перед стабільним сортуванням). Пул ≥ (k + 1) × структура → без повторів k попередніх спроб.
 * Комбінація з меншим пулом → null.
 * @template {{ topic_id: string, type: string, last_issued_at: Date | null }} Q
 * @param {Q[]} pool
 * @param {{ topicId: string, questionType: string, questionCount: number }[]} structure
 * @returns {Q[] | null}
 */
export function pickMockQuestions(pool, structure) {
  const at = (/** @type {Q} */ q) => q.last_issued_at?.getTime() ?? -Infinity;
  const picked = [];
  for (const s of structure) {
    const candidates = shuffle(
      pool.filter((q) => q.topic_id === s.topicId && q.type === s.questionType),
    ).sort((a, b) => at(a) - at(b));
    if (candidates.length < s.questionCount) return null;
    picked.push(...candidates.slice(0, s.questionCount));
  }
  return picked;
}
