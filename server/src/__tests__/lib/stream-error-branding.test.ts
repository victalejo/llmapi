import { describe, expect, it } from 'vitest';
import { brandStreamErrorEvent, brandStreamErrors, GENERIC_ERROR_MESSAGES } from '../../lib/provider-name-redaction.js';

const LEAK = 'Provider error (MiniMax M2.5 (upstream)): upstream returned a different or missing model identity';
const FAILED = GENERIC_ERROR_MESSAGES.failed;

describe('brandStreamErrorEvent', () => {
  it('gives every stream error shape the message of a 502', () => {
    // OpenAI chat completions
    expect(brandStreamErrorEvent({ error: { message: LEAK, type: 'stream_error' } }))
      .toEqual({ error: { message: FAILED, type: 'stream_error' } });
    // Anthropic
    expect(brandStreamErrorEvent({ type: 'error', error: { type: 'api_error', message: LEAK } }))
      .toEqual({ type: 'error', error: { type: 'api_error', message: FAILED } });
    // Gemini
    expect(brandStreamErrorEvent({ error: { code: 502, message: LEAK, status: 'UNAVAILABLE' } }))
      .toEqual({ error: { code: 502, message: FAILED, status: 'UNAVAILABLE' } });
    // Ollama
    expect(brandStreamErrorEvent({ error: LEAK, done: true })).toEqual({ error: FAILED, done: true });
    // Responses: response.failed and the bare error event
    expect(brandStreamErrorEvent({ type: 'response.failed', response: { id: 'r1', status: 'failed', error: { message: LEAK, type: 'stream_error' } } }))
      .toEqual({ type: 'response.failed', response: { id: 'r1', status: 'failed', error: { message: FAILED, type: 'stream_error' } } });
    expect(brandStreamErrorEvent({ type: 'error', code: 'x', message: LEAK, sequence_number: 4, cause_detail: 'groq key 7' }))
      .toEqual({ type: 'error', code: 'x', message: FAILED, sequence_number: 4 });
  });

  it('keeps only the public fields of a failed response error', () => {
    const event = {
      type: 'response.failed',
      response: {
        id: 'r1',
        status: 'failed',
        error: { code: 'all_providers_exhausted', type: 'rate_limit_error', message: LEAK, pausedKeyCount: 3, retryAtMs: 1798321004000, cause: 'cooldown', cause_detail: 'groq key 7 cooling down' },
      },
    };
    expect(brandStreamErrorEvent(event)).toEqual({
      type: 'response.failed',
      response: { id: 'r1', status: 'failed', error: { code: 'all_providers_exhausted', type: 'rate_limit_error', message: FAILED } },
    });
  });

  it('returns any other event as the same object', () => {
    const chunk = { choices: [{ index: 0, delta: { content: 'el error fue mío' } }] };
    expect(brandStreamErrorEvent(chunk)).toBe(chunk);
    const completed = { type: 'response.completed', response: { status: 'completed', error: null } };
    expect(brandStreamErrorEvent(completed)).toBe(completed);
  });
});

describe('brandStreamErrors', () => {
  it('rewrites the error lines of SSE and NDJSON chunks only', () => {
    const sse = `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message: LEAK } })}\n\n`;
    expect(brandStreamErrors(sse)).toBe(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message: FAILED } })}\n\n`);
    expect(brandStreamErrors(`${JSON.stringify({ error: LEAK, done: true })}\n`)).toBe(`${JSON.stringify({ error: FAILED, done: true })}\n`);
  });

  it('leaves text that only mentions errors byte for byte', () => {
    const content = 'data: {"choices":[{"index":0,"delta":{"content":"un \\"error\\" típico"}}]}\n\n';
    expect(brandStreamErrors(content)).toBe(content);
    expect(brandStreamErrors('data: {"error": not json\n')).toBe('data: {"error": not json\n');
  });
});
