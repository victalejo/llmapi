import type { Request, Response } from 'express';
import { getConversation, updateConversation, type Conversation } from '../services/chat-store.js';
import { relayChat } from '../services/chat-relay.js';
import { answerWithTools, storeResult, type TurnEmit } from '../services/chat-answer.js';
import { cleanGeneratedTitle, TITLE_MAX_TOKENS, TITLE_PROMPT } from '../services/chat-title.js';

// One answer turn of the /chat API: streams the model's reply as SSE, stores
// it, and on a first exchange names the conversation. See routes/chat.ts for
// the event contract and services/chat-answer.ts for the answer itself.

export interface TurnOptions {
  owner: number;
  token: string;
  conv: Conversation;
  /** Regenerate: answer the last user message and replace the old answer only on success. */
  regenerate: boolean;
  /** Last user message id the model answers (the history is cut there). */
  uptoId: number;
  /** On a first exchange: the opening message and the fallback title it got. */
  first: { message: string; fallbackTitle: string } | null;
  /** The page runs Python in the browser: offer run_python. */
  python?: boolean;
}

function writeEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function runTurn(req: Request, res: Response, opts: TurnOptions): Promise<void> {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const controller = new AbortController();
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });
  const port = req.socket.localPort ?? 0;
  const { conv, token, owner } = opts;
  const emit: TurnEmit = (event, data) => writeEvent(res, event, data);

  try {
    const { result, meta } = await answerWithTools(emit, opts, {
      port,
      token,
      model: conv.model,
      signal: controller.signal,
      clientIp: req.ip,
    });
    storeResult(opts, result, meta, emit);

    if (result.ok && opts.first && !controller.signal.aborted) {
      const title = await generateTitle(port, token, conv.model, opts.first.message, controller.signal, req.ip);
      // Only replace the fallback: a rename made meanwhile wins.
      const current = getConversation(owner, conv.id);
      if (title && current && current.title === opts.first.fallbackTitle) {
        updateConversation(owner, conv.id, { title });
        writeEvent(res, 'title', { title });
      }
    }
  } catch (err) {
    // E.g. the conversation was deleted from another tab mid-answer.
    console.error('[chat] turn failed:', err instanceof Error ? err.message : err);
    writeEvent(res, 'error', { message: 'No se pudo guardar la respuesta.' });
  } finally {
    if (!res.writableEnded) res.end();
  }
}

async function generateTitle(
  port: number,
  token: string,
  model: string | null,
  firstMessage: string,
  signal: AbortSignal,
  clientIp: string | undefined,
): Promise<string | null> {
  const result = await relayChat({
    port,
    token,
    model,
    stream: false,
    maxTokens: TITLE_MAX_TOKENS,
    signal,
    clientIp,
    messages: [
      { role: 'system', content: TITLE_PROMPT },
      { role: 'user', content: firstMessage.slice(0, 2000) },
    ],
  });
  return result.ok ? cleanGeneratedTitle(result.content) : null;
}
