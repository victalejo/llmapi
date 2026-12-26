import type { Scheduler } from '../lib/scheduler.js';
import { tokenOfOwner } from '../lib/portal-auth.js';
import {
  appendMessage,
  countConversations,
  createConversation,
  MAX_CONVERSATIONS_PER_KEY,
} from './chat-store.js';
import { answerWithTools, claimTurn, releaseTurn, storeResult, type AnswerOptions, type TurnEmit } from './chat-answer.js';
import { dueTaskIds, recordRun, recordWebhook, startRun, taskForRun, type ChatTask, type RunStatus } from './chat-tasks.js';
import { buildPayload, deliverWebhook } from './chat-webhook.js';
import { runDateLabel } from './chat-schedule.js';

// Runs the /chat scheduled tasks. Every TICK_MS the due ones start, at most
// MAX_CONCURRENT_RUNS at a time across all keys (the rest wait for a later
// tick). A run answers the task's prompt like a chat turn without a browser
// (same tools, no Python), in a new conversation of the task's key, then
// POSTs the result to the task's webhook if it has one.
//
// The run acts with the owner's own key (lib/portal-auth.ts, tokenOfOwner)
// through the public /v1 surface, so its caps and allowed models apply as if
// the user had asked.

const TICK_MS = 30_000;
export const MAX_CONCURRENT_RUNS = 2;
const RUN_TIMEOUT_MS = 5 * 60_000;
const TIMEOUT_MESSAGE = 'La tarea tardó demasiado y se detuvo.';

const running = new Set<number>();
let listenPort = 0;
const quiet: TurnEmit = () => {};

export const isTaskRunning = (id: number): boolean => running.has(id);

export function startChatTasks(scheduler: Scheduler, port: number): () => void {
  listenPort = port;
  return scheduler.every(TICK_MS, () => runDueTasks(), { name: 'chat-tasks' });
}

interface RunOutcome {
  status: RunStatus;
  error: string | null;
  conversationId: number | null;
  answer: string | null;
  sources: Array<{ title: string; url: string }>;
}

/** Tells the model it runs unattended, and when: nobody is there to answer a question. */
export function taskPreamble(now: number, timezone: string): string {
  const when = new Intl.DateTimeFormat('es', {
    timeZone: timezone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(now));
  return [
    `Esta es una tarea programada por el usuario; se ejecuta el ${when} (zona ${timezone}).`,
    'El usuario no está conectado: no le hagas preguntas ni pidas confirmación, responde completo con lo que puedas averiguar.',
  ].join(' ');
}

const failed = (error: string, conversationId: number | null = null): RunOutcome =>
  ({ status: 'failed', error, conversationId, answer: null, sources: [] });

/** The task's prompt answered in a new conversation of its owner. */
async function answerTask(owner: number, task: ChatTask, port: number, now: number): Promise<RunOutcome> {
  const token = tokenOfOwner(owner);
  if (!token) return failed('La llave de esta tarea ya no está activa.');
  if (countConversations(owner) >= MAX_CONVERSATIONS_PER_KEY) {
    return failed(`Límite de ${MAX_CONVERSATIONS_PER_KEY} conversaciones alcanzado: borra alguna para que la tarea pueda guardar su resultado.`);
  }
  const conv = createConversation(owner, { title: `${task.name} · ${runDateLabel(now, task.timezone)}`, model: task.model });
  claimTurn(conv.id);
  try {
    const question = appendMessage(conv.id, { role: 'user', content: task.prompt });
    const opts: AnswerOptions = { owner, conv, regenerate: false, uptoId: question.id, preamble: taskPreamble(now, task.timezone) };
    const signal = AbortSignal.timeout(RUN_TIMEOUT_MS);
    const { result, meta } = await answerWithTools(quiet, opts, { port, token, model: task.model, signal });
    const stored = storeResult(opts, result, meta, quiet);
    const sources = meta?.sources ?? [];
    if (stored.message) return { status: 'ok', error: null, conversationId: conv.id, answer: stored.message.content, sources };
    // Only a timeout aborts a run, and storeResult keeps no error for an abort.
    if (!result.ok && result.aborted) {
      appendMessage(conv.id, { role: 'assistant', content: TIMEOUT_MESSAGE, model: conv.model, isError: true });
    }
    const partial = result.ok ? null : result.partial || null;
    return { status: 'failed', error: result.ok || !result.aborted ? stored.error : TIMEOUT_MESSAGE, conversationId: conv.id, answer: partial, sources };
  } finally {
    releaseTurn(conv.id);
  }
}

async function execute(taskId: number, port: number, scheduled: boolean): Promise<void> {
  const found = taskForRun(taskId);
  if (!found) return;
  const { owner, task } = found;
  const startedAt = Date.now();
  startRun(taskId, startedAt, scheduled);
  let outcome: RunOutcome;
  try {
    outcome = await answerTask(owner, task, port, startedAt);
  } catch (err) {
    // E.g. the conversation was deleted while the task ran.
    console.error(`[chat-tasks] task ${taskId} failed:`, err instanceof Error ? err.message : err);
    outcome = failed('No se pudo completar la tarea.');
  }
  recordRun(taskId, outcome);
  if (!task.webhookUrl || !task.webhookSecret) return;
  const payload = buildPayload({
    type: 'task.run',
    task: { id: task.id, name: task.name },
    run: {
      status: outcome.status,
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date().toISOString(),
      conversationId: outcome.conversationId,
      model: task.model,
    },
    answer: outcome.answer,
    error: outcome.error,
    sources: outcome.sources,
  });
  const delivery = await deliverWebhook(task.webhookUrl, task.webhookSecret, payload);
  recordWebhook(taskId, delivery.ok ? { status: 'ok', error: null } : { status: 'failed', error: delivery.error });
}

export type LaunchResult = 'started' | 'running' | 'busy';

/**
 * Starts a run in the background. `scheduled` moves the task to its next
 * time; a run asked by hand leaves the schedule alone.
 */
export function launchTask(taskId: number, port: number, scheduled = false): LaunchResult {
  if (running.has(taskId)) return 'running';
  if (running.size >= MAX_CONCURRENT_RUNS) return 'busy';
  running.add(taskId);
  void execute(taskId, port, scheduled)
    .catch(err => console.error(`[chat-tasks] task ${taskId} crashed:`, err instanceof Error ? err.message : err))
    .finally(() => running.delete(taskId));
  return 'started';
}

/** Starts the tasks whose time has come, as many as there is room for. */
export function runDueTasks(now = Date.now(), port = listenPort): void {
  if (!port) return;
  const room = MAX_CONCURRENT_RUNS - running.size;
  if (room <= 0) return;
  // A started task is no longer due: startRun moved it on.
  for (const id of dueTaskIds(now, room)) launchTask(id, port, true);
}

/** Resolves once no run is in flight (tests and shutdown). */
export async function settleRuns(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (running.size > 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
}
