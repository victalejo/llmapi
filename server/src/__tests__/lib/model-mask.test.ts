import { describe, expect, it } from 'vitest';
import { maskModelInText, maskModelInValue } from '../../lib/model-mask.js';

describe('maskModelInValue', () => {
  it('renames model fields at any depth and drops _routed_via, without mutating', () => {
    const input = {
      model: 'gemini-3.7-flash',
      _routed_via: { platform: 'google', model: 'gemini-3.7-flash' },
      message: { model: 'gemini-3.7-flash', content: [{ text: 'the model field is "model"' }] },
      modelVersion: 'gemini-3.7-flash',
      usage: { prompt_tokens: 1 },
    };
    const out = maskModelInValue(input, 'victalejo-v1') as any;
    expect(out).toEqual({
      model: 'victalejo-v1',
      message: { model: 'victalejo-v1', content: [{ text: 'the model field is "model"' }] },
      modelVersion: 'victalejo-v1',
      usage: { prompt_tokens: 1 },
    });
    expect(input.model).toBe('gemini-3.7-flash');
  });

  it('drops a top-level provider field, but not one deeper down', () => {
    const out = maskModelInValue({ id: 'gen-1', provider: 'Mistral', model: 'mistral-large', results: [{ provider: 'kept' }] }, 'v1');
    expect(out).toEqual({ id: 'gen-1', model: 'v1', results: [{ provider: 'kept' }] });
  });

  it('drops the top-level routing fields and x_ extensions of moderation and fusion bodies', () => {
    const out = maskModelInValue({
      id: 'fusion-1',
      model: 'fusion',
      _provider: 'openai',
      _fusion: { panel: [{ platform: 'groq', model: 'llama-3.3-70b' }], judge: { platform: 'cerebras', model: 'qwen' } },
      x_fusion: { judge: 'cerebras/qwen', panel: [{ platform: 'groq' }] },
      x_groq: { id: 'req_1' },
      choices: [{ message: { content: 'ok', x_note: 'kept' } }],
    }, 'v1');
    expect(out).toEqual({ id: 'fusion-1', model: 'v1', choices: [{ message: { content: 'ok', x_note: 'kept' } }] });
  });

  it('passes primitives and null through', () => {
    expect(maskModelInValue(null, 'v')).toBeNull();
    expect(maskModelInValue('model', 'v')).toBe('model');
  });
});

describe('maskModelInText', () => {
  it('masks SSE chunks and keeps them valid JSON', () => {
    const chunk = 'data: {"id":"x","model":"qwen3.8-flash","choices":[],"_routed_via":{"platform":"electronhub","model":"qwen3.8-flash"}}\n\n';
    const out = maskModelInText(chunk, 'victalejo-v1');
    expect(out).toBe('data: {"id":"x","model":"victalejo-v1","choices":[]}\n\n');
    expect(JSON.parse(out.slice(6))).toEqual({ id: 'x', model: 'victalejo-v1', choices: [] });
  });

  it('handles _routed_via first in an object and escaped model ids', () => {
    expect(maskModelInText('{"_routed_via":{"platform":"a","model":"b"},"model":"a\\"b"}', 'v1'))
      .toBe('{"model":"v1"}');
  });

  it('leaves escaped JSON inside string content alone', () => {
    const text = '{"content":"{\\"model\\":\\"gpt\\"}","model":"real"}';
    const out = maskModelInText(text, 'v1');
    expect(JSON.parse(out)).toEqual({ content: '{"model":"gpt"}', model: 'v1' });
  });

  it('drops the top-level provider field of bodies and stream events', () => {
    const chunk = 'data: {"id":"gen-1","provider":"Mistral","model":"mistralai/mistral-large","choices":[{"delta":{"content":"\\"provider\\":\\"x\\""}}]}\n\n';
    const out = maskModelInText(chunk, 'v1');
    expect(JSON.parse(out.slice(6, out.indexOf('\n')))).toEqual({ id: 'gen-1', model: 'v1', choices: [{ delta: { content: '"provider":"x"' } }] });
    expect(maskModelInText('{"provider":"cloudflare","data":[{"embedding":[1]}]}', 'v1')).toBe('{"data":[{"embedding":[1]}]}');
  });

  it('drops _fusion and x_ fields from stream events', () => {
    const frame = 'data: {"id":"f","model":"fusion","choices":[{"index":0,"delta":{}}],"_fusion":{"event":"judge","platform":"cerebras","model":"qwen"}}\n\n'
      + 'data: {"id":"c","model":"llama","choices":[{"index":0,"delta":{"content":"hi"}}],"x_groq":{"id":"req_1"}}\n\n';
    const out = maskModelInText(frame, 'v1');
    expect(out).toBe('data: {"id":"f","model":"v1","choices":[{"index":0,"delta":{}}]}\n\n'
      + 'data: {"id":"c","model":"v1","choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n');
  });

  it('drops the fusion route from Responses metadata, in a stream event too', () => {
    const event = 'event: response.completed\ndata: {"type":"response.completed","sequence_number":9,"response":{"id":"r","model":"fusion",'
      + '"metadata":{"fusion":"true","fusion_panel":"groq/llama-3.3-70b,google/gemini","fusion_judge":"cerebras/qwen","fusion_synthesized":"true"}}}\n\n';
    expect(maskModelInText(event, 'v1')).toBe('event: response.completed\ndata: {"type":"response.completed","sequence_number":9,"response":{"id":"r","model":"v1",'
      + '"metadata":{"fusion":"true","fusion_synthesized":"true"}}}\n\n');
    expect(maskModelInValue({ model: 'fusion', metadata: { fusion: 'true', fusion_panel: 'groq/llama', fusion_judge: 'none' } }, 'v1'))
      .toEqual({ model: 'v1', metadata: { fusion: 'true' } });
  });

  it('leaves text with no top-level provider byte for byte', () => {
    const text = 'data: {"choices":[{"delta":{"content":"the \\"provider\\" key"}}],"usage":{"provider":"x"}}\n\n';
    expect(maskModelInText(text, 'v1')).toBe(text);
  });

  it('JSON-escapes the public name', () => {
    expect(maskModelInText('{"model":"x"}', 'a"b')).toBe('{"model":"a\\"b"}');
  });
});
