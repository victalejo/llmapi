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
 * Adds the identity prompt when one is set; returns `messages` unchanged
 * otherwise. It goes first, and again after the conversation's last user
 * message: some upstream models answer "who are you?" with their own built-in
 * identity when the instruction is only at the start (agnes-2.5-flash did in
 * about 4 of 10 tries), and the repeat closest to the question fixed it. The
 * repeat is skipped when the conversation ends on anything else (a tool result,
 * an assistant prefill), where no question about identity is pending.
 */
export function injectIdentityPrompt(messages: ChatMessage[], prompt: string = getIdentityPrompt()): ChatMessage[] {
  if (prompt.length === 0) return messages;
  const identity: ChatMessage = { role: 'system', content: prompt };
  const endsOnUser = messages.length > 0 && messages[messages.length - 1].role === 'user';
  return endsOnUser ? [identity, ...messages, identity] : [identity, ...messages];
}
