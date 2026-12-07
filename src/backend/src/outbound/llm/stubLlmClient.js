// StubLlmClient (ILlmClient): детермінований фейк для dev і тестів (LLM_PROVIDER=stub,
// за замовчуванням). Мережевих викликів і витрат немає (CLAUDE.md §7).
/** @typedef {import('../../core/ports/index.js').ILlmClient} ILlmClient */
import { createHash } from 'node:crypto';

/** @implements {ILlmClient} */
export class StubLlmClient {
  /** @type {import('../../core/ports/index.js').ILlmClient['generate']} */
  async generate({ prompt }) {
    const seed = createHash('sha256').update(prompt).digest('hex').slice(0, 8);
    return {
      content: JSON.stringify({ questions: [], seed }),
      model: 'stub',
      stopReason: 'end_turn',
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}
