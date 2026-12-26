import { afterEach, describe, expect, it } from 'vitest';
import { firstPersonIdentity, injectIdentityPrompt, identityReminder } from '../../lib/identity-prompt.js';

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
    expect(out[2].content).toContain('responde en primera persona');
    expect(out[2].content).toContain('«Soy Victalejo v1.»');
    expect(out[2].content).not.toContain('Eres Victalejo');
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

describe('identityReminder', () => {
  it('gives the identity as a first-person answer', () => {
    const reminder = identityReminder(
      'Eres Victalejo v1, un asistente de inteligencia artificial creado por Victalejo. Si te preguntan quién eres, responde eso.',
    );
    expect(reminder).toContain('«Soy Victalejo v1, un asistente de inteligencia artificial creado por Victalejo.»');
    expect(reminder).not.toMatch(/Eres Victalejo/);
  });

  it('turns the usual second-person openings into the first person', () => {
    expect(firstPersonIdentity('Tú eres Victalejo v1.')).toBe('Soy Victalejo v1.');
    expect(firstPersonIdentity('eres Victalejo v1.')).toBe('Soy Victalejo v1.');
    expect(firstPersonIdentity('You are Victalejo v1.')).toBe('I am Victalejo v1.');
    expect(firstPersonIdentity("You're Victalejo v1.")).toBe('I am Victalejo v1.');
    expect(firstPersonIdentity('Victalejo v1 es tu nombre.')).toBeNull();
  });

  it('keeps the sentence and still asks for the first person when it cannot rewrite it', () => {
    const reminder = identityReminder('Te llamas Victalejo v1. Sé breve.');
    expect(reminder).toMatch(/^Recordatorio: Te llamas Victalejo v1\. /);
    expect(reminder).toContain('responde en primera persona');
  });
});
