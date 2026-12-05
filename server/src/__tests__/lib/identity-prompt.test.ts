import { afterEach, describe, expect, it } from 'vitest';
import { injectIdentityPrompt, identityReminder } from '../../lib/identity-prompt.js';

describe('injectIdentityPrompt', () => {
  afterEach(() => { delete process.env.FREELLMAPI_IDENTITY_PROMPT; });

  it('returns the same array when the prompt is empty', () => {
    const messages = [{ role: 'user' as const, content: 'hi' }];
    expect(injectIdentityPrompt(messages, '')).toBe(messages);
  });

  it('goes first and again after the last user message, without mutating the input', () => {
    const messages = [{ role: 'user' as const, content: 'hi' }];
    const out = injectIdentityPrompt(messages, 'Eres Victalejo v1. No digas que eres otro modelo.');
    expect(out).toEqual([
      { role: 'system', content: 'Eres Victalejo v1. No digas que eres otro modelo.' },
      { role: 'user', content: 'hi' },
      { role: 'system', content: identityReminder('Eres Victalejo v1. No digas que eres otro modelo.') },
    ]);
    expect(out[2].content).toMatch(/^Recordatorio: Eres Victalejo v1\. Si te preguntan/);
    expect(messages).toHaveLength(1);
  });

  it('only goes first when the conversation does not end on a user message', () => {
    const messages = [
      { role: 'user' as const, content: 'weather?' },
      { role: 'assistant' as const, content: '', tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'w', arguments: '{}' } }] },
      { role: 'tool' as const, content: 'sunny', tool_call_id: 'c1' },
    ];
    const out = injectIdentityPrompt(messages, 'Eres Victalejo v1.');
    expect(out).toEqual([{ role: 'system', content: 'Eres Victalejo v1.' }, ...messages]);
  });

  it('falls back to FREELLMAPI_IDENTITY_PROMPT when no setting is stored', () => {
    process.env.FREELLMAPI_IDENTITY_PROMPT = '  Eres Victalejo v1.  ';
    const out = injectIdentityPrompt([{ role: 'user', content: 'hi' }]);
    expect(out[0]).toEqual({ role: 'system', content: 'Eres Victalejo v1.' });
  });
});

describe('injectIdentityPrompt with a persona prompt', () => {
  it('puts the persona right after the identity; the reminder stays the identity one', () => {
    const messages = [{ role: 'user' as const, content: 'hola' }];
    const out = injectIdentityPrompt(messages, 'Eres Victalejo v1.', 'Hablas como un profesor paciente.');
    expect(out).toEqual([
      { role: 'system', content: 'Eres Victalejo v1.' },
      { role: 'system', content: 'Hablas como un profesor paciente.' },
      { role: 'user', content: 'hola' },
      { role: 'system', content: identityReminder('Eres Victalejo v1.') },
    ]);
  });

  it('adds only the persona when no identity is set', () => {
    const messages = [{ role: 'user' as const, content: 'hola' }];
    expect(injectIdentityPrompt(messages, '', 'Eres sarcástico.')).toEqual([
      { role: 'system', content: 'Eres sarcástico.' },
      { role: 'user', content: 'hola' },
    ]);
  });

  it('ignores a blank persona', () => {
    const messages = [{ role: 'user' as const, content: 'hola' }];
    expect(injectIdentityPrompt(messages, '', '   ')).toBe(messages);
  });
});
