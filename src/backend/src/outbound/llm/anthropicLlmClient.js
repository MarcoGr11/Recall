// AnthropicLlmClient (ILlmClient, ADR-001): @anthropic-ai/sdk з maxRetries: 0 — повторні
// спроби виконує лише BullMQ; тайм-аут виклику 60 с; модель — зі змінної середовища; без tool
// use (SRS-FUN-25). Помилки провайдера → LlmError з kind (§2.8.3, крок 7).
/** @typedef {import('../../core/ports/index.js').ILlmClient} ILlmClient */
import Anthropic, { APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk';
import { LlmError } from '../../core/errors/index.js';

/**
 * retry-after: секунди або HTTP-дата → мс.
 * @param {string | null | undefined} v
 */
export function retryAfterMs(v) {
  if (!v) return undefined;
  const s = Number(v);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** @param {unknown} err @returns {LlmError} */
export function toLlmError(err) {
  if (err instanceof APIConnectionTimeoutError) return new LlmError('timeout', { cause: err });
  if (err instanceof APIError && err.status !== undefined) {
    const { status } = err;
    if (status === 400 || status === 401 || status === 403)
      return new LlmError('rejected', { status, cause: err });
    if (status === 429)
      return new LlmError('rate-limited', {
        status,
        retryAfterMs: retryAfterMs(err.headers?.get('retry-after')),
        cause: err,
      });
    return new LlmError('unavailable', { status, cause: err });
  }
  return new LlmError('unavailable', { cause: err }); // мережа, інші коди
}

/** @implements {ILlmClient} */
export class AnthropicLlmClient {
  /** @param {{ apiKey: string, model: string, timeoutMs?: number }} options */
  constructor({ apiKey, model, timeoutMs = 60_000 }) {
    this.client = new Anthropic({ apiKey, maxRetries: 0, timeout: timeoutMs });
    this.model = model;
  }

  /** @type {import('../../core/ports/index.js').ILlmClient['generate']} */
  async generate({ system, prompt, maxTokens }) {
    let res;
    try {
      res = await this.client.messages.create({
        model: this.model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: prompt }],
      });
    } catch (err) {
      throw toLlmError(err);
    }
    return {
      content: res.content.map((b) => (b.type === 'text' ? b.text : '')).join(''),
      model: res.model,
      stopReason: res.stop_reason,
      usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
    };
  }
}
