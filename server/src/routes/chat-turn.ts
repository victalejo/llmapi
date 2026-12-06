import type { Request, Response } from 'express';
import type { ChatMessage } from '@freellmapi/shared/types.js';
import {
  appendMessage,
  dropTrailingAssistant,
  getConversation,
  historyForModel,
  updateConversation,
  usedWebContent,
  type Conversation,
  type MessageMeta,
} from '../services/chat-store.js';
import { relayChat, type RelayOptions, type RelayResult } from '../services/chat-relay.js';
import { memoryPrompt } from '../services/chat-memory.js';
import { projectContext } from '../services/chat-project-context.js';
import {
  chatTools,
  describeCall,
  MAX_CALLS_PER_ROUND,
  MAX_TOOL_ROUNDS,
  TOOLS_PROMPT,
  ToolSession,
} from '../services/chat-tools.js';

const EMPTY_ANSWER = 'El modelo no dio una respuesta. Puedes regenerarla.';

/** The gateway's refusal when no enabled model can call tools (routes/proxy.ts). */
const isNoToolModelError = (message: string): boolean => /tool-capable|tool-calling/i.test(message);
import { cleanGeneratedTitle, TITLE_MAX_TOKENS, TITLE_PROMPT } from '../services/chat-title.js';
import { awaitPythonResult, PYTHON_PROMPT } from '../services/chat-python.js';
import { randomUUID } from 'node:crypto';

// One answer turn of the /chat API: streams the model's reply as SSE, stores
// it, and on a first exchange names the conversation. See routes/chat.ts for
// the event contract.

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

// Conversations with a turn running. One turn at a time per conversation: two
// at once would interleave answers, and a regenerate would delete the other's.
const activeTurns = new Set<number>();

/** Claims the conversation for a turn; false when one is already running. */
export function claimTurn(conversationId: number): boolean {
  if (activeTurns.has(conversationId)) return false;
  activeTurns.add(conversationId);
  return true;
}

export function releaseTurn(conversationId: number): void {
  activeTurns.delete(conversationId);
}

function writeEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function storeResult(opts: TurnOptions, result: RelayResult, meta: MessageMeta | null, res: Response): void {
  const { conv, regenerate } = opts;
  if (result.ok) {
    if (regenerate) dropTrailingAssistant(conv.id);
    const message = appendMessage(conv.id, { role: 'assistant', content: result.content, model: conv.model, meta });
    writeEvent(res, 'done', { message });
    return;
  }
  // A failed regenerate keeps the old answer: nothing is stored.
  if (regenerate) {
    if (!result.aborted) writeEvent(res, 'error', { message: result.message });
    return;
  }
  if (result.partial) appendMessage(conv.id, { role: 'assistant', content: result.partial, model: conv.model, meta });
  if (!result.aborted) {
    const stored = appendMessage(conv.id, { role: 'assistant', content: result.message, model: conv.model, isError: true });
    writeEvent(res, 'error', { message: result.message, stored });
  }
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

  try {
    const { result, meta } = await answerWithTools(res, opts, {
      port,
      token,
      model: conv.model,
      signal: controller.signal,
      clientIp: req.ip,
    });
    storeResult(opts, result, meta, res);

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

type RelayBase = Pick<RelayOptions, 'port' | 'token' | 'model' | 'signal' | 'clientIp'>;

/**
 * The answer, with the tools: the model may call tools for up to
 * MAX_TOOL_ROUNDS rounds; the server runs them and hands the results back.
 * The user sees the text of every round as it streams, plus a `tool` event
 * per call. Returns everything shown as the answer's content.
 */
async function answerWithTools(
  res: Response,
  opts: TurnOptions,
  base: RelayBase,
): Promise<{ result: RelayResult; meta: MessageMeta | null }> {
  const history = historyForModel(opts.conv.id, undefined, opts.uptoId);
  const memory = memoryPrompt(opts.owner);
  const project = await projectContext(opts.owner, opts.conv.projectId, history);
  const system = (withTools: boolean): ChatMessage => ({
    role: 'system',
    content: [withTools ? TOOLS_PROMPT : '', withTools && opts.python ? PYTHON_PROMPT : '', project?.prompt ?? '', memory]
      .filter(Boolean)
      .join('\n\n'),
  });
  const documents = project?.documents ?? [];
  // What the answer used: the tools of the session and the project documents.
  const metaOf = (): MessageMeta | null => {
    const tools = session.meta();
    if (documents.length === 0) return tools;
    return { ...(tools ?? {}), documents };
  };
  const userTexts = history.filter(m => m.role === 'user').map(m => String(m.content));
  // Document excerpts are untrusted like web pages: they block save_memory too.
  const untrusted = usedWebContent(opts.conv.id, opts.uptoId) || (project?.documents.length ?? 0) > 0;
  // run_python: the browser runs the code and posts the result back.
  const python = opts.python
    ? (_callId: string, code: string, signal: AbortSignal) => {
      const runId = randomUUID();
      writeEvent(res, 'python', { runId, code });
      return awaitPythonResult(opts.conv.id, runId, signal);
    }
    : null;
  const session = new ToolSession(opts.owner, userTexts, undefined, untrusted, python);
  const messages: ChatMessage[] = [system(true), ...history];
  const tools = chatTools(undefined, opts.python === true);
  let shown = '';
  let separate = false;
  const onDelta = (text: string) => {
    // Text of a later round starts on its own paragraph.
    const piece = separate && shown ? `\n\n${text}` : text;
    separate = false;
    shown += piece;
    writeEvent(res, 'delta', { text: piece });
  };
  const failure = (message: string, aborted = false): { result: RelayResult; meta: MessageMeta | null } =>
    ({ result: { ok: false, message, partial: shown, aborted }, meta: metaOf() });

  for (let round = 0; ; round++) {
    const offerTools = round < MAX_TOOL_ROUNDS;
    separate = round > 0;
    let result = await relayChat({ ...base, messages, onDelta, ...(offerTools ? { tools } : {}) });
    // No enabled model can call tools: answer without them (and without
    // telling the model it has them).
    if (!result.ok && round === 0 && !result.aborted && !result.partial && isNoToolModelError(result.message)) {
      const plain = memory || project ? [system(false), ...history] : history;
      result = await relayChat({ ...base, messages: plain, onDelta });
    }
    if (!result.ok) return failure(result.message, result.aborted);

    const calls = offerTools ? result.toolCalls.slice(0, MAX_CALLS_PER_ROUND) : [];
    if (calls.length === 0) {
      if (!shown.trim()) return failure(EMPTY_ANSWER);
      return { result: { ok: true, content: shown, toolCalls: [] }, meta: metaOf() };
    }

    messages.push({ role: 'assistant', content: result.content, tool_calls: calls });
    for (const call of calls) {
      // A departed user: run nothing more (a memory they never saw saved).
      if (base.signal.aborted) return failure('', true);
      const label = describeCall(call);
      writeEvent(res, 'tool', { id: call.id, label, state: 'running' });
      const run = await session.run(call, base.signal);
      writeEvent(res, 'tool', { id: call.id, label, state: run.ok ? 'done' : 'failed' });
      messages.push({ role: 'tool', tool_call_id: call.id, content: run.output });
    }
    if (base.signal.aborted) return failure('', true);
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
