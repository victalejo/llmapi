import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getSetting, setSetting } from '../db/index.js';
import { getRequestPersonaPrompt } from './client-context.js';

// Gateway-wide identity prompt. When set, every chat request that reaches a
// model through this gateway (OpenAI, Responses, Anthropic, Gemini and Ollama
// surfaces; unified and client keys alike) starts with this system message, so
// whichever upstream model answers presents itself the same way.
//
// It goes FIRST, ahead of a client key's enforced prompt and the caller's own
// system message: those still apply, but cannot replace the identity. Empty
// means off, and the request passes through untouched.
//
// Precedence: dashboard setting > FREELLMAPI_IDENTITY_PROMPT env var > off.
// The setting row stores '' when the operator clears it, which turns it off
// even when the env var is set.

export const IDENTITY_PROMPT_SETTING = 'identity_prompt';
export const MAX_IDENTITY_PROMPT_LENGTH = 8000;

export function getIdentityPrompt(): string {
  try {
    const stored = getSetting(IDENTITY_PROMPT_SETTING);
    if (stored !== undefined) return stored.trim();
  } catch {
    // DB may not be initialized yet in isolated unit tests; fall through to env.
  }
  return (process.env.FREELLMAPI_IDENTITY_PROMPT ?? '').trim();
}

export function setIdentityPrompt(prompt: string): string {
  const value = prompt.trim();
  setSetting(IDENTITY_PROMPT_SETTING, value);
  return value;
}

/** The prompt's first sentence (who the model is), at most 300 characters. */
function identitySentence(prompt: string): string {
  return prompt.split(/(?<=[.!?])\s+/)[0]?.slice(0, 300).trim() ?? '';
}

/**
 * The identity sentence as the model would say it: "Eres X" becomes "Soy X"
 * and "You are X" becomes "I am X". Null when the sentence does not open in
 * one of those forms. Given as the example answer, it keeps the model from
 * repeating the operator's second-person wording ("Eres Victalejo v1…") as
 * its reply.
 */
export function firstPersonIdentity(sentence: string): string | null {
  const forms: [RegExp, string][] = [
    [/^(?:tú\s+|tu\s+)?eres\s+/i, 'Soy '],
    [/^you\s+are\s+/i, 'I am '],
    [/^you're\s+/i, 'I am '],
  ];
  for (const [pattern, replacement] of forms) {
    if (pattern.test(sentence)) return sentence.replace(pattern, replacement);
  }
  return null;
}

/**
 * The short reminder that follows the last user message: who the model is,
 * as a first-person answer, plus a one-line rule. Short on purpose: in
 * production probes agnes-2.5-flash kept its identity 39 of 40 times with a
 * reminder after the question, but only about half the time when the whole
 * prompt was repeated there or when it was only at the start.
 */
export function identityReminder(prompt: string): string {
  const sentence = identitySentence(prompt);
  const answer = firstPersonIdentity(sentence);
  if (answer) {
    return 'Recordatorio: si te preguntan por tu identidad, tu modelo o tu creador, responde en primera persona '
      + `y en el idioma del usuario, con esta idea: «${answer}» No nombres otro modelo ni otra empresa.`;
  }
  return `Recordatorio: ${sentence} Si te preguntan por tu identidad, tu modelo o tu creador, responde en primera persona `
    + 'y en el idioma del usuario; no nombres otro modelo ni otra empresa.';
}

/**
 * Adds the identity prompt when one is set; returns `messages` unchanged
 * otherwise. The full prompt goes first, and a short reminder of it follows the
 * conversation's last user message (see identityReminder). The reminder is
 * skipped when the conversation ends on anything else (a tool result, an
 * assistant prefill), where no question about identity is pending.
 *
 * A persona prompt (the brand model's systemPrompt, read from the request
 * context by default) goes right after the identity, so a persona can shape
 * the tone but not replace who the model says it is.
 */
export function injectIdentityPrompt(
  messages: ChatMessage[],
  prompt: string = getIdentityPrompt(),
  persona: string = getRequestPersonaPrompt(),
): ChatMessage[] {
  const personaText = persona.trim();
  const head: ChatMessage[] = [
    ...(prompt.length > 0 ? [{ role: 'system' as const, content: prompt }] : []),
    ...(personaText.length > 0 ? [{ role: 'system' as const, content: personaText }] : []),
  ];
  if (head.length === 0) return messages;
  const endsOnUser = messages.length > 0 && messages[messages.length - 1].role === 'user';
  if (prompt.length === 0 || !endsOnUser) return [...head, ...messages];
  return [...head, ...messages, { role: 'system', content: identityReminder(prompt) }];
}
