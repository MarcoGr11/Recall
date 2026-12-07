// AnthropicLlmClient (ILlmClient, ADR-001): @anthropic-ai/sdk з maxRetries: 0 — повторні
// спроби виконує лише BullMQ; тайм-аут виклику 60 с; модель — зі змінної середовища.
/** @typedef {import('../../core/ports/index.js').ILlmClient} ILlmClient */
import Anthropic from '@anthropic-ai/sdk';

/** @implements {ILlmClient} */
export class AnthropicLlmClient {
  /** @param {{ apiKey: string, model: string, timeoutMs?: number }} options */
  constructor({ apiKey, model, timeoutMs = 60_000 }) {
    this.client = new Anthropic({ apiKey, maxRetries: 0, timeout: timeoutMs });
    this.model = model;
  }

  /** @type {import('../../core/ports/index.js').ILlmClient['generate']} */
  async generate({ system, prompt, maxTokens }) {
    const res = await this.client.messages.create({
      model: this.model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: prompt }],
    });
    return {
      content: res.content.map((b) => (b.type === 'text' ? b.text : '')).join(''),
      model: res.model,
      stopReason: res.stop_reason,
      usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
    };
  }
}
