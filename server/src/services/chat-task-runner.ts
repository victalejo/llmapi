import type { Scheduler } from '../lib/scheduler.js';
import { tokenOfOwner } from '../lib/portal-auth.js';
import { hashClientProfileKey, UNIFIED_API_KEY_ID } from '../lib/system-prompt.js';
import { checkClientKeyAdmission, getClientKeyLimits, getClientKeyUsage } from './client-key-limits.js';
import {
  appendMessage,
  countConversations,
  createConversation,
  deleteConversation,
  MAX_CONVERSATIONS_PER_KEY,
} from './chat-store.js';
import {
  answerWithTools,
  claimTurn,
  isTurnActive,
  releaseTurn,
  storeResult,
  type AnswerOptions,
  type TurnEmit,
} from './chat-answer.js';
import {
  disableTask,
  dueTasks,
  KEEP_RUNS_PER_TASK,
  linkRun,
  recordRun,
  recordWebhook,
  runsBeyond,
  startRun,
  taskForRun,
  type RunStatus,
  type TaskForRun,
} from './chat-tasks.js';
import { buildPayload, deliverWebhook } from './chat-webhook.js';
import { runDateLabel } from './chat-schedule.js';

// Runs the /chat scheduled tasks. Every TICK_MS the due ones start, at most
// MAX_CONCURRENT_RUNS at a time and one per key (the rest wait for a later
// tick). A run answers the task's prompt like a chat turn without a browser
// (same tools, no Python), in a new conversation of the task's key; the
// task keeps its latest KEEP_RUNS_PER_TASK conversations. Then the result
// goes to the task's webhook, if it has one, outside the run's slot.
//
// The run acts with the owner's own key (lib/portal-auth.ts, tokenOfOwner)
// through the public /v1 surface, so its caps and allowed models apply as if
// the user had asked. It only runs while that key is the one that saved the
// task: a regenerated (perhaps leaked) key switches the task off until the
// owner saves it again.

const TICK_MS = 30_000;
export const MAX_CONCURRENT_RUNS = 2;
/** Due tasks looked at per tick; owners already running are skipped. */
const DUE_BATCH = 50;
const RUN_TIMEOUT_MS = 5 * 60_000;
const TIMEOUT_MESSAGE = 'La tarea tardó demasiado y se detuvo.';
export const KEY_CHANGED_MESSAGE = 'Tu llave de acceso cambió desde que se guardó la tarea. Revísala y vuelve a activarla: al activarla se quita su webhook; para conservarlo, escríbelo de nuevo en el formulario y tendrá un secreto nuevo.';
const KEY_GONE_MESSAGE = 'La llave de esta tarea ya no está activa.';
const KEY_EXPIRED_MESSAGE = 'Tu llave de acceso caducó.';
const KEY_CAPPED_MESSAGE = 'Se alcanzó el límite de uso de tu llave: esta ejecución no se hizo.';

/** Tasks answering now, and the owners they belong to. */
const running = new Set<number>();
const busyOwners = new Set<number>();
/** Webhook deliveries in flight (they run after the slot is freed). */
const deliveries = new Set<Promise<void>>();
let listenPort = 0;
const quiet: TurnEmit = () => {};

export const isTaskRunning = (id: number): boolean => running.has(id);

export function startChatTasks(scheduler: Scheduler, port: number): () => void {
  listenPort = port;
  return scheduler.every(TICK_MS, () => runDueTasks(), { name: 'chat-tasks' });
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

type Access = { ok: true; token: string } | { ok: false; error: string; stop: boolean };

/** The key to run a task with, while it may: same key that saved it, not expired, within its caps. */
function accessFor(owner: number, keyHash: string): Access {
  const token = tokenOfOwner(owner);
  if (!token) return { ok: false, error: KEY_GONE_MESSAGE, stop: true };
  if (hashClientProfileKey(token) !== keyHash) return { ok: false, error: KEY_CHANGED_MESSAGE, stop: true };
  if (owner !== UNIFIED_API_KEY_ID) {
    const verdict = checkClientKeyAdmission(getClientKeyLimits(owner), () => getClientKeyUsage(owner));
    if (!verdict.allowed) {
      return verdict.code === 'key_expired'
        ? { ok: false, error: KEY_EXPIRED_MESSAGE, stop: true }
        : { ok: false, error: KEY_CAPPED_MESSAGE, stop: false };
    }
  }
  return { ok: true, token };
}

interface RunOutcome {
  status: RunStatus;
  error: string | null;
  conversationId: number | null;
  answer: string | null;
  sources: Array<{ title: string; url: string }>;
  /** False when the run never started (its key could not run it): nothing to tell the webhook. */
  notify: boolean;
}

const failed = (error: string, notify = true): RunOutcome =>
  ({ status: 'failed', error, conversationId: null, answer: null, sources: [], notify });

/** The task's prompt answered in a new conversation of its owner. */
async function answerTask(found: TaskForRun, port: number, now: number): Promise<RunOutcome> {
  const { owner, task } = found;
  const access = accessFor(owner, found.keyHash);
  if (!access.ok) {
    if (access.stop) disableTask(task.id);
    return failed(access.error, false);
  }
  // Room for this run: the task's oldest conversations go (not one in use).
  for (const id of runsBeyond(task.id, KEEP_RUNS_PER_TASK - 1)) {
    if (!isTurnActive(id)) deleteConversation(owner, id);
  }
  if (countConversations(owner) >= MAX_CONVERSATIONS_PER_KEY) {
    return failed(`Límite de ${MAX_CONVERSATIONS_PER_KEY} conversaciones alcanzado: borra alguna para que la tarea pueda guardar su resultado.`);
  }
  const conv = createConversation(owner, { title: `${task.name} · ${runDateLabel(now, task.timezone)}`, model: task.model });
  linkRun(task.id, conv.id);
  claimTurn(conv.id);
  try {
    const question = appendMessage(conv.id, { role: 'user', content: task.prompt });
    const opts: AnswerOptions = { owner, conv, regenerate: false, uptoId: question.id, preamble: taskPreamble(now, task.timezone) };
    const signal = AbortSignal.timeout(RUN_TIMEOUT_MS);
    const { result, meta } = await answerWithTools(quiet, opts, { port, token: access.token, model: task.model, signal });
    const stored = storeResult(opts, result, meta, quiet);
    const sources = meta?.sources ?? [];
    if (stored.message) {
      return { status: 'ok', error: null, conversationId: conv.id, answer: stored.message.content, sources, notify: true };
    }
    // Only a timeout aborts a run, and storeResult keeps no error for an abort.
    const timedOut = !result.ok && result.aborted;
    if (timedOut) appendMessage(conv.id, { role: 'assistant', content: TIMEOUT_MESSAGE, model: conv.model, isError: true });
    return {
      status: 'failed',
      error: timedOut ? TIMEOUT_MESSAGE : stored.error,
      conversationId: conv.id,
      answer: result.ok ? null : result.partial || null,
      sources,
      notify: true,
    };
  } finally {
    releaseTurn(conv.id);
  }
}

/** Sends a run's result to the task's webhook as the task is now (it may have changed meanwhile). */
async function deliverResult(taskId: number, owner: number, model: string | null, startedAt: number, finishedAt: number, outcome: RunOutcome): Promise<void> {
  const current = taskForRun(taskId);
  if (!current || current.owner !== owner) return;
  const { task } = current;
  if (!task.webhookUrl || !task.webhookSecret) return;
  // A key regenerated or disabled during the run: its result stays home.
  const access = accessFor(owner, current.keyHash);
  if (!access.ok && access.stop) return;
  const payload = buildPayload({
    type: 'task.run',
    task: { id: task.id, name: task.name },
    run: {
      status: outcome.status,
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date(finishedAt).toISOString(),
      conversationId: outcome.conversationId,
      model,
    },
    answer: outcome.answer,
    error: outcome.error,
    sources: outcome.sources,
  });
  const delivery = await deliverWebhook(task.webhookUrl, task.webhookSecret, payload);
  recordWebhook(taskId, delivery.ok ? { status: 'ok', error: null } : { status: 'failed', error: delivery.error });
}

/** Runs a task; returns its webhook delivery, to start once the run's slot is free. */
async function execute(taskId: number, port: number, scheduled: boolean): Promise<(() => Promise<void>) | null> {
  const found = taskForRun(taskId);
  if (!found) return null;
  const startedAt = Date.now();
  startRun(taskId, startedAt, scheduled);
  let outcome: RunOutcome;
  try {
    outcome = await answerTask(found, port, startedAt);
  } catch (err) {
    // E.g. the conversation was deleted while the task ran.
    console.error(`[chat-tasks] task ${taskId} failed:`, err instanceof Error ? err.message : err);
    outcome = failed('No se pudo completar la tarea.');
  }
  recordRun(taskId, outcome);
  if (!outcome.notify) return null;
  const finishedAt = Date.now();
  return () => deliverResult(taskId, found.owner, found.task.model, startedAt, finishedAt, outcome);
}

export type LaunchResult = 'started' | 'running' | 'owner-busy' | 'busy';

/**
 * Starts a run in the background. `scheduled` moves the task to its next
 * time; a run asked by hand leaves the schedule alone.
 */
export function launchTask(taskId: number, owner: number, port: number, scheduled = false): LaunchResult {
  if (running.has(taskId)) return 'running';
  if (busyOwners.has(owner)) return 'owner-busy';
  if (running.size >= MAX_CONCURRENT_RUNS) return 'busy';
  running.add(taskId);
  busyOwners.add(owner);
  void execute(taskId, port, scheduled)
    .catch(err => {
      console.error(`[chat-tasks] task ${taskId} crashed:`, err instanceof Error ? err.message : err);
      return null;
    })
    .finally(() => {
      running.delete(taskId);
      busyOwners.delete(owner);
    })
    .then(deliver => {
      if (!deliver) return;
      const delivery: Promise<void> = deliver()
        .catch(err => console.error(`[chat-tasks] task ${taskId} webhook:`, err instanceof Error ? err.message : err))
        .finally(() => deliveries.delete(delivery));
      deliveries.add(delivery);
    });
  return 'started';
}

/** Starts the tasks whose time has come, as many as there is room for. */
export function runDueTasks(now = Date.now(), port = listenPort): void {
  if (!port) return;
  // A started task is no longer due: startRun moved it on. One whose owner
  // is busy stays due for a later tick.
  for (const { id, owner } of dueTasks(now, DUE_BATCH)) {
    if (running.size >= MAX_CONCURRENT_RUNS) break;
    launchTask(id, owner, port, true);
  }
}

/** Resolves once no run or delivery is in flight (tests and shutdown). */
export async function settleRuns(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while ((running.size > 0 || deliveries.size > 0) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
