// StubLlmClient (ILlmClient): детермінований фейк для dev і тестів (LLM_PROVIDER=stub,
// за замовчуванням). Мережевих викликів і витрат немає (CLAUDE.md §7). Повертає валідну
// відповідь lecture_test з кількістю питань із промпту: перше речення документа — в
// формулюваннях, щоб у dev було видно, з якого PDF створено чернетки.
/** @typedef {import('../../core/ports/index.js').ILlmClient} ILlmClient */

/** @implements {ILlmClient} */
export class StubLlmClient {
  /** @type {import('../../core/ports/index.js').ILlmClient['generate']} */
  async generate({ prompt }) {
    const count = Number(/Кількість питань: (\d+)/.exec(prompt)?.[1] ?? 5);
    const doc = /<document>\n([\s\S]*?)\n<\/document>/.exec(prompt)?.[1] ?? '';
    const topic = doc.replace(/\s+/g, ' ').trim().slice(0, 80) || 'лекція';
    const questions = Array.from({ length: count }, (_, i) => ({
      type: i % 4 === 3 ? 'multi' : 'single',
      stem: `Питання ${i + 1} (заглушка) за текстом: «${topic}»`,
      explanation: 'Чернетку створено StubLlmClient без виклику Claude API.',
      options: [
        { text: `Правильний варіант ${i + 1}`, isCorrect: true },
        { text: `Хибний варіант ${i + 1}`, isCorrect: false },
        { text: `Ще один варіант ${i + 1}`, isCorrect: i % 4 === 3 },
      ],
    }));
    return {
      content: JSON.stringify({ questions }),
      model: 'stub',
      stopReason: 'end_turn',
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}
