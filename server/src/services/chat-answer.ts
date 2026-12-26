import { randomUUID } from 'node:crypto';
import type { ChatMessage } from '@freellmapi/shared/types.js';
import {
  appendMessage,
  dropTrailingAssistant,
  historyForModel,
  usedWebContent,
  type Conversation,
  type MessageMeta,
  type StoredMessage,
} from './chat-store.js';
import { relayChat, type RelayOptions, type RelayResult } from './chat-relay.js';
import { memoryPrompt } from './chat-memory.js';
import { projectContext } from './chat-project-context.js';
import {
  chatTools,
  describeCall,
  MAX_CALLS_PER_ROUND,
  MAX_TOOL_ROUNDS,
  TOOLS_PROMPT,
  ToolSession,
} from './chat-tools.js';
import { awaitPythonResult, PYTHON_PROMPT } from './chat-python.js';

// One answer of the /chat assistant: the model with its tools, and the answer
// stored in the conversation. routes/chat-turn.ts streams it to the browser
// as SSE; services/chat-task-runner.ts runs it unattended for a scheduled
// task. Events (`delta`, `tool`, `python`, `done`, `error`) go to `emit`; see
// routes/chat.ts for their contract.

/** Receives the turn's events; a no-op when nobody is watching. */
export type TurnEmit = (event: string, data: unknown) => void;

export interface AnswerOptions {
  owner: number;
  conv: Conversation;
  /** Regenerate: answer the last user message and replace the old answer only on success. */
  regenerate: boolean;
  /** Last user message id the model answers (the history is cut there). */
  uptoId: number;
  /** The page runs Python in the browser: offer run_python. */
  python?: boolean;
  /** Said to the model before everything else, e.g. that a scheduled task runs unattended. */
  preamble?: string;
}

export type RelayBase = Pick<RelayOptions, 'port' | 'token' | 'model' | 'signal' | 'clientIp'>;

const EMPTY_ANSWER = 'El modelo no dio una respuesta. Puedes regenerarla.';

/** The gateway's refusal when no enabled model can call tools (routes/proxy.ts). */
const isNoToolModelError = (message: string): boolean => /tool-capable|tool-calling/i.test(message);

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

export const isTurnActive = (conversationId: number): boolean => activeTurns.has(conversationId);

/** What a turn left in the conversation: the answer, or why there is none. */
export interface StoredTurn {
  message: StoredMessage | null;
  error: string | null;
}

export function storeResult(opts: AnswerOptions, result: RelayResult, meta: MessageMeta | null, emit: TurnEmit): StoredTurn {
  const { conv, regenerate } = opts;
  if (result.ok) {
    if (regenerate) dropTrailingAssistant(conv.id);
    const message = appendMessage(conv.id, { role: 'assistant', content: result.content, model: conv.model, meta });
    emit('done', { message });
    return { message, error: null };
  }
  // A failed regenerate keeps the old answer: nothing is stored.
  if (regenerate) {
    if (!result.aborted) emit('error', { message: result.message });
    return { message: null, error: result.message };
  }
  if (result.partial) appendMessage(conv.id, { role: 'assistant', content: result.partial, model: conv.model, meta });
  if (!result.aborted) {
    const stored = appendMessage(conv.id, { role: 'assistant', content: result.message, model: conv.model, isError: true });
    emit('error', { message: result.message, stored });
  }
  return { message: null, error: result.message || 'Cancelado.' };
}

/**
 * The answer, with the tools: the model may call tools for up to
 * MAX_TOOL_ROUNDS rounds; the server runs them and hands the results back.
 * The text of every round goes out as it streams, plus a `tool` event per
 * call. Returns everything shown as the answer's content.
 */
export async function answerWithTools(
  emit: TurnEmit,
  opts: AnswerOptions,
  base: RelayBase,
): Promise<{ result: RelayResult; meta: MessageMeta | null }> {
  const history = historyForModel(opts.conv.id, undefined, opts.uptoId);
  const memory = memoryPrompt(opts.owner);
  const project = await projectContext(opts.owner, opts.conv.projectId, history);
  const system = (withTools: boolean): ChatMessage => ({
    role: 'system',
    content: [opts.preamble ?? '', withTools ? TOOLS_PROMPT : '', withTools && opts.python ? PYTHON_PROMPT : '', project?.prompt ?? '', memory]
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
      emit('python', { runId, code });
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
    emit('delta', { text: piece });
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
      const plain = memory || project || opts.preamble ? [system(false), ...history] : history;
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
      emit('tool', { id: call.id, label, state: 'running' });
      const run = await session.run(call, base.signal);
      emit('tool', { id: call.id, label, state: run.ok ? 'done' : 'failed' });
      messages.push({ role: 'tool', tool_call_id: call.id, content: run.output });
    }
    if (base.signal.aborted) return failure('', true);
  }
}
