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

  it('JSON-escapes the public name', () => {
    expect(maskModelInText('{"model":"x"}', 'a"b')).toBe('{"model":"a\\"b"}');
  });
});
