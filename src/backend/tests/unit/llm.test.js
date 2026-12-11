import nock from 'nock';
import { afterEach, describe, expect, it } from 'vitest';
import { AnthropicLlmClient } from '../../src/outbound/llm/anthropicLlmClient.js';
import { StubLlmClient } from '../../src/outbound/llm/stubLlmClient.js';

const API = 'https://api.anthropic.com';
const request = { system: 'sys', prompt: 'Тема: SQL', maxTokens: 100 };

afterEach(() => nock.cleanAll());

describe('AnthropicLlmClient (nock, без справжнього Claude API)', () => {
  const client = () => new AnthropicLlmClient({ apiKey: 'test-key', model: 'claude-haiku-5-5' });

  it('sends model, system and max_tokens and maps the response', async () => {
    let body;
    nock(API)
      .post('/v1/messages', (b) => ((body = b), true))
      .reply(200, {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: '{"questions":[]}' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 12, output_tokens: 5 },
      });
    const res = await client().generate(request);
    expect(body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 100, system: 'sys' });
    expect(res).toEqual({
      content: '{"questions":[]}',
      model: 'claude-haiku-5-5',
      stopReason: 'end_turn',
      usage: { inputTokens: 12, outputTokens: 5 },
    });
  });

  it('does not retry by itself: retries belong to BullMQ (maxRetries: 0)', async () => {
    const scope = nock(API)
      .post('/v1/messages')
      .reply(529, { type: 'error', error: { type: 'overloaded_error', message: 'x' } });
    await expect(client().generate(request)).rejects.toMatchObject({
      kind: 'unavailable',
      status: 529,
    });
    expect(scope.isDone()).toBe(true);
    expect(nock.pendingMocks()).toEqual([]);
  });
});

describe('StubLlmClient', () => {
  it('is deterministic and costs nothing', async () => {
    const stub = new StubLlmClient();
    const [a, b] = await Promise.all([stub.generate(request), stub.generate(request)]);
    expect(a).toEqual(b);
    expect(a.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });
});

describe('network guard (tests/setup.js)', () => {
  it('blocks any unmocked call to the real Claude API', async () => {
    const client = new AnthropicLlmClient({ apiKey: 'test-key', model: 'm' });
    const err = await client.generate(request).catch((e) => e);
    const messages = [];
    for (let e = err; e; e = e.cause) messages.push(String(e.message));
    expect(messages.join('\n')).toMatch(/Nock: Disallowed net connect/);
  });
});
