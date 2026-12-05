import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getSetting, setSetting } from '../db/index.js';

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

/**
 * The short reminder that follows the last user message: the prompt's first
 * sentence (who the model is) plus a one-line rule. Short on purpose: in
 * production probes agnes-2.5-flash kept its identity 39 of 40 times with this
 * reminder after the question, but only about half the time when the whole
 * prompt was repeated there or when it was only at the start.
 */
export function identityReminder(prompt: string): string {
  const firstSentence = prompt.split(/(?<=[.!?])\s+/)[0]?.slice(0, 300).trim() ?? '';
  return `Recordatorio: ${firstSentence} Si te preguntan por tu identidad, tu modelo o tu creador, responde solo eso; no nombres otro modelo ni otra empresa.`;
}

/**
 * Adds the identity prompt when one is set; returns `messages` unchanged
 * otherwise. The full prompt goes first, and a short reminder of it follows the
 * conversation's last user message (see identityReminder). The reminder is
 * skipped when the conversation ends on anything else (a tool result, an
 * assistant prefill), where no question about identity is pending.
 */
export function injectIdentityPrompt(messages: ChatMessage[], prompt: string = getIdentityPrompt()): ChatMessage[] {
  if (prompt.length === 0) return messages;
  const identity: ChatMessage = { role: 'system', content: prompt };
  const endsOnUser = messages.length > 0 && messages[messages.length - 1].role === 'user';
  if (!endsOnUser) return [identity, ...messages];
  return [identity, ...messages, { role: 'system', content: identityReminder(prompt) }];
}
