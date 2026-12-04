import { afterEach, describe, expect, it } from 'vitest';
import { injectIdentityPrompt } from '../../lib/identity-prompt.js';

describe('injectIdentityPrompt', () => {
  afterEach(() => { delete process.env.FREELLMAPI_IDENTITY_PROMPT; });

  it('returns the same array when the prompt is empty', () => {
    const messages = [{ role: 'user' as const, content: 'hi' }];
    expect(injectIdentityPrompt(messages, '')).toBe(messages);
  });

  it('prepends the prompt without mutating the input', () => {
    const messages = [{ role: 'user' as const, content: 'hi' }];
    const out = injectIdentityPrompt(messages, 'Eres Victalejo v1.');
    expect(out).toEqual([{ role: 'system', content: 'Eres Victalejo v1.' }, { role: 'user', content: 'hi' }]);
    expect(messages).toHaveLength(1);
  });

  it('falls back to FREELLMAPI_IDENTITY_PROMPT when no setting is stored', () => {
    process.env.FREELLMAPI_IDENTITY_PROMPT = '  Eres Victalejo v1.  ';
    const out = injectIdentityPrompt([{ role: 'user', content: 'hi' }]);
    expect(out[0]).toEqual({ role: 'system', content: 'Eres Victalejo v1.' });
  });
});
