// StubLlmClient (ILlmClient): детермінований фейк для dev і тестів (LLM_PROVIDER=stub,
// за замовчуванням). Мережевих викликів і витрат немає (CLAUDE.md §7). Повертає валідну
// відповідь lecture_test з кількістю питань із промпту: перше речення документа — в
// формулюваннях, щоб у dev було видно, з якого PDF створено чернетки. Для mock_questions —
// по 2 варіанти на кожне питання партії; питання зразка g належить парі структури, у межі
// кумулятивної кількості якої потрапляє g, тож пул кожної пари — рівно 2 × кількість.
/** @typedef {import('../../core/ports/index.js').ILlmClient} ILlmClient */

/** @implements {ILlmClient} */
export class StubLlmClient {
  /** @type {import('../../core/ports/index.js').ILlmClient['generate']} */
  async generate({ prompt }) {
    const mock = /Питання зразка: (\d+)–(\d+) з \d+\nСтруктура: (.*)\n/.exec(prompt);
    if (mock) return reply(mockQuestions(Number(mock[1]), Number(mock[2]), JSON.parse(mock[3])));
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
    return reply({ questions });
  }
}

/** @param {object} body */
const reply = (body) => ({
  content: JSON.stringify(body),
  model: 'stub',
  stopReason: /** @type {const} */ ('end_turn'),
  usage: { inputTokens: 0, outputTokens: 0 },
});

/**
 * @param {number} from @param {number} to
 * @param {{ topicId: string, type: string, questionCount: number }[]} structure
 */
function mockQuestions(from, to, structure) {
  const slots = structure.flatMap((p) => Array(p.questionCount).fill(p));
  const n = to - from + 1;
  const sourceQuestions = Array.from({ length: n }, (_, i) => `Питання зразка ${from + i}`);
  const variants = Array.from({ length: n * 2 }, (_, k) => {
    const no = from + Math.floor(k / 2);
    const { topicId, type } = slots[no - 1];
    return {
      sourceIndex: Math.floor(k / 2) + 1,
      topicId,
      type,
      stem: `Тренувальний варіант ${(k % 2) + 1} до питання ${no} (заглушка) з іншим контекстом`,
      explanation: 'Чернетку створено StubLlmClient без виклику Claude API.',
      options: [
        { text: `Правильна відповідь ${no}.${k % 2}`, isCorrect: true },
        { text: `Хибна відповідь ${no}.${k % 2}`, isCorrect: false },
        { text: `Ще одна відповідь ${no}.${k % 2}`, isCorrect: type === 'multi' },
      ],
    };
  });
  return { sourceQuestions, variants };
}
