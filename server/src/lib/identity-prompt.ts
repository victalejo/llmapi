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

/** Prepends the identity prompt when one is set; returns `messages` unchanged otherwise. */
export function injectIdentityPrompt(messages: ChatMessage[], prompt: string = getIdentityPrompt()): ChatMessage[] {
  if (prompt.length === 0) return messages;
  return [{ role: 'system', content: prompt }, ...messages];
}
