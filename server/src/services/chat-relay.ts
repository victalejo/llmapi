import type { ChatMessage } from '@freellmapi/shared/types.js';

// The /chat app's way to the models: it calls this same server's
// /v1/chat/completions over loopback, authenticated with the user's own key.
// Going through the public surface (instead of calling the router in process)
// keeps every rule an API caller gets: client-key caps and allowed models,
// brand rewrite and persona prompt, identity prompt, error redaction and the
// request log under the user's key.

export const CHAT_USER_AGENT = 'victalejo-chat/1';

export interface RelayOptions {
  /** Port this server listens on (the inbound request's local port). */
  port: number;
  token: string;
  model: string | null;
  messages: ChatMessage[];
  signal: AbortSignal;
  /** The end user's address, so the request log and rate limiter see them. */
  clientIp?: string | null;
  stream?: boolean;
  maxTokens?: number;
  onDelta?: (text: string) => void;
}

export type RelayResult =
  | { ok: true; content: string }
  | { ok: false; message: string; partial: string; aborted: boolean };

const GENERIC_ERROR = 'No se pudo obtener una respuesta. Inténtalo de nuevo.';
const CUT_OFF_ERROR = 'La respuesta se cortó antes de terminar. Puedes regenerarla.';

function errorMessageOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const error = (body as { error?: unknown }).error;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return null;
}

function finishReasonOf(chunk: unknown): string | null {
  const choices = (chunk as { choices?: Array<{ finish_reason?: unknown }> }).choices;
  const reason = choices?.[0]?.finish_reason;
  return typeof reason === 'string' ? reason : null;
}

function deltaOf(chunk: unknown): string {
  const choices = (chunk as { choices?: Array<{ delta?: { content?: unknown } }> }).choices;
  const content = choices?.[0]?.delta?.content;
  return typeof content === 'string' ? content : '';
}

function messageContentOf(body: unknown): string {
  const choices = (body as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
  const content = choices?.[0]?.message?.content;
  return typeof content === 'string' ? content : '';
}

interface Accumulator { content: string }

async function readStream(res: Response, acc: Accumulator, onDelta: (text: string) => void): Promise<RelayResult> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  // A stream that ends without [DONE] or a finish_reason was cut off upstream.
  let finished = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') finished = true;
      if (data === '' || data === '[DONE]') continue;
      let chunk: unknown;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      const error = errorMessageOf(chunk);
      if (error) return { ok: false, message: error, partial: acc.content, aborted: false };
      const text = deltaOf(chunk);
      if (text) {
        acc.content += text;
        onDelta(text);
      }
      if (finishReasonOf(chunk)) finished = true;
    }
  }
  if (!finished) return { ok: false, message: CUT_OFF_ERROR, partial: acc.content, aborted: false };
  return { ok: true, content: acc.content };
}

export async function relayChat(opts: RelayOptions): Promise<RelayResult> {
  const stream = opts.stream ?? true;
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${opts.port}/v1/chat/completions`, {
      method: 'POST',
      signal: opts.signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${opts.token}`,
        'user-agent': CHAT_USER_AGENT,
        ...(opts.clientIp ? { 'x-forwarded-for': opts.clientIp } : {}),
      },
      body: JSON.stringify({
        ...(opts.model ? { model: opts.model } : {}),
        messages: opts.messages,
        stream,
        ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
      }),
    });
  } catch {
    return { ok: false, message: GENERIC_ERROR, partial: '', aborted: opts.signal.aborted };
  }

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    return { ok: false, message: errorMessageOf(body) ?? GENERIC_ERROR, partial: '', aborted: false };
  }

  const acc: Accumulator = { content: '' };
  try {
    if (!stream) return { ok: true, content: messageContentOf(await res.json()) };
    return await readStream(res, acc, opts.onDelta ?? (() => {}));
  } catch {
    return { ok: false, message: GENERIC_ERROR, partial: acc.content, aborted: opts.signal.aborted };
  }
}
