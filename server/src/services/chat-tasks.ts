import { randomBytes } from 'node:crypto';
import { getDb } from '../db/index.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { nextRunAfter, normalizeSchedule, parseSchedule, type TaskSchedule } from './chat-schedule.js';

// Scheduled tasks of the /chat app: a prompt the assistant answers on a
// schedule, in a new conversation of the owner's key, optionally POSTed to a
// webhook (services/chat-task-runner.ts runs them). Owned by a key like
// conversations (owner_key_id: client_profiles.id, or 0 for the unified key);
// every function that takes an owner scopes by it. A task also remembers the
// hash of the key that saved it (keyHash: hashClientProfileKey of the
// caller's token), and only runs while the owner's key is still that one.

export const MAX_TASKS_PER_KEY = 20;
export const MAX_TASK_NAME_LENGTH = 120;
export const MAX_TASK_PROMPT_LENGTH = 8000;
export const MAX_WEBHOOK_URL_LENGTH = 2000;
const MAX_ERROR_LENGTH = 500;
/** Conversations a task keeps: a run beyond this deletes the oldest of its own. */
export const KEEP_RUNS_PER_TASK = 20;
export const INTERRUPTED_MESSAGE = 'La ejecución se interrumpió antes de terminar.';

export type RunStatus = 'ok' | 'failed';

export interface ChatTask {
  id: number;
  name: string;
  prompt: string;
  model: string | null;
  schedule: TaskSchedule;
  timezone: string;
  enabled: boolean;
  webhookUrl: string | null;
  /** Signs the webhook deliveries (services/chat-webhook.ts); null without a webhook. */
  webhookSecret: string | null;
  /** When it runs next; null when disabled or a one-off already ran. */
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: RunStatus | null;
  lastError: string | null;
  /** The conversation of the last run, while it still exists. */
  lastConversationId: number | null;
  lastWebhookStatus: RunStatus | null;
  lastWebhookError: string | null;
  createdAt: number;
  updatedAt: number;
  /** Hash of the key that saved the task: routes compare it with the caller's, and never send it. */
  keyHash: string;
}

export interface TaskInput {
  name: string;
  prompt: string;
  model?: string | null;
  schedule: TaskSchedule;
  timezone: string;
  /** A checked https URL (routes/chat-tasks.ts), or null for none. */
  webhookUrl?: string | null;
  enabled?: boolean;
}

export interface TaskPatch extends Partial<TaskInput> {
  /** Issue a new webhook secret (the old one stops verifying). */
  rotateSecret?: boolean;
}

/** A task that cannot be saved as asked; the message is for the user. */
export class TaskInputError extends Error {}

export const PAST_DATE_MESSAGE = 'Esa fecha ya pasó: elige una fecha y hora futuras.';

interface TaskRow {
  id: number;
  owner_key_id: number;
  name: string;
  prompt: string;
  model: string | null;
  schedule_json: string;
  timezone: string;
  enabled: number;
  key_hash: string;
  webhook_url: string | null;
  webhook_secret_enc: string | null;
  webhook_secret_iv: string | null;
  webhook_secret_tag: string | null;
  next_run_at_ms: number | null;
  last_run_at_ms: number | null;
  last_status: RunStatus | null;
  last_error: string | null;
  live_conversation_id: number | null;
  last_webhook_status: RunStatus | null;
  last_webhook_error: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

// The last run's conversation only while the owner still has it.
const SELECT_TASK = `
  SELECT t.*, c.id AS live_conversation_id
  FROM chat_tasks t
  LEFT JOIN chat_conversations c ON c.id = t.last_conversation_id AND c.owner_key_id = t.owner_key_id`;

const clean = (text: string, max: number): string => text.trim().slice(0, max);
const cleanName = (name: string): string => clean(name.replace(/\s+/g, ' '), MAX_TASK_NAME_LENGTH);
const cleanModel = (model: string | null | undefined): string | null => (model ?? '').trim() || null;

function secretOf(row: TaskRow): string | null {
  if (!row.webhook_secret_enc || !row.webhook_secret_iv || !row.webhook_secret_tag) return null;
  try {
    return decrypt(row.webhook_secret_enc, row.webhook_secret_iv, row.webhook_secret_tag);
  } catch {
    return null;
  }
}

function toTask(row: TaskRow): ChatTask {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    model: row.model,
    // A row this module wrote always parses; a damaged one shows as a disabled weekly task.
    schedule: parseSchedule(row.schedule_json) ?? { kind: 'weekly', days: [], time: '00:00' },
    timezone: row.timezone,
    enabled: row.enabled === 1,
    webhookUrl: row.webhook_url,
    webhookSecret: row.webhook_url ? secretOf(row) : null,
    nextRunAt: row.next_run_at_ms,
    lastRunAt: row.last_run_at_ms,
    lastStatus: row.last_status,
    lastError: row.last_error,
    lastConversationId: row.live_conversation_id,
    lastWebhookStatus: row.last_webhook_status,
    lastWebhookError: row.last_webhook_error,
    createdAt: row.created_at_ms,
    updatedAt: row.updated_at_ms,
    keyHash: row.key_hash,
  };
}

/** A fresh webhook secret, encrypted for storage. */
function newSecret(): { encrypted: string; iv: string; authTag: string } {
  return encrypt(`whsec_${randomBytes(24).toString('base64url')}`);
}

function rowOf(id: number): TaskRow | undefined {
  return getDb().prepare(`${SELECT_TASK} WHERE t.id = ?`).get(id) as TaskRow | undefined;
}

function ownedRow(owner: number, id: number): TaskRow | undefined {
  return getDb().prepare(`${SELECT_TASK} WHERE t.id = ? AND t.owner_key_id = ?`).get(id, owner) as TaskRow | undefined;
}

/** When an enabled task runs next; refuses a one-off whose time has passed. */
function scheduleNext(schedule: TaskSchedule, timezone: string, enabled: boolean, now: number): number | null {
  if (!enabled) return null;
  const next = nextRunAfter(schedule, timezone, now);
  if (next === null) throw new TaskInputError(PAST_DATE_MESSAGE);
  return next;
}

export function listTasks(owner: number): ChatTask[] {
  const rows = getDb().prepare(`${SELECT_TASK} WHERE t.owner_key_id = ? ORDER BY t.id`).all(owner) as TaskRow[];
  return rows.map(toTask);
}

export function getTask(owner: number, id: number): ChatTask | null {
  const row = ownedRow(owner, id);
  return row ? toTask(row) : null;
}

export function countTasks(owner: number): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM chat_tasks WHERE owner_key_id = ?').get(owner) as { n: number }).n;
}

export function createTask(owner: number, input: TaskInput, keyHash: string, now = Date.now()): ChatTask {
  const schedule = normalizeSchedule(input.schedule);
  const enabled = input.enabled ?? true;
  const next = scheduleNext(schedule, input.timezone, enabled, now);
  const webhookUrl = input.webhookUrl?.trim() || null;
  const secret = webhookUrl ? newSecret() : null;
  const result = getDb().prepare(`
    INSERT INTO chat_tasks (
      owner_key_id, name, prompt, model, schedule_json, timezone, enabled, key_hash,
      webhook_url, webhook_secret_enc, webhook_secret_iv, webhook_secret_tag,
      next_run_at_ms, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    owner, cleanName(input.name), clean(input.prompt, MAX_TASK_PROMPT_LENGTH), cleanModel(input.model),
    JSON.stringify(schedule), input.timezone, enabled ? 1 : 0, keyHash,
    webhookUrl, secret?.encrypted ?? null, secret?.iv ?? null, secret?.authTag ?? null,
    next, now, now,
  );
  return getTask(owner, Number(result.lastInsertRowid))!;
}

/** Saves an edit; the task then runs with the key that made it (keyHash). */
export function updateTask(owner: number, id: number, patch: TaskPatch, keyHash: string, now = Date.now()): ChatTask | null {
  const row = ownedRow(owner, id);
  if (!row) return null;
  const current = toTask(row);
  const schedule = patch.schedule ? normalizeSchedule(patch.schedule) : current.schedule;
  const timezone = patch.timezone ?? current.timezone;
  const enabled = patch.enabled ?? current.enabled;
  // A new schedule, zone or switch moves the next run; any other edit keeps it.
  const reschedule = patch.schedule !== undefined || patch.timezone !== undefined || patch.enabled !== undefined;
  const next = reschedule ? scheduleNext(schedule, timezone, enabled, now) : row.next_run_at_ms;

  // Saved by another key than before (the old one was regenerated, maybe
  // because it leaked): the webhook stays only if this save names it, and
  // then with a new secret, since whoever held the old key saw the old one.
  const rebound = row.key_hash !== keyHash;
  const webhookUrl = patch.webhookUrl === undefined
    ? (rebound ? null : current.webhookUrl)
    : patch.webhookUrl?.trim() || null;
  const urlChanged = webhookUrl !== current.webhookUrl;
  let secret: { encrypted: string | null; iv: string | null; authTag: string | null } = {
    encrypted: row.webhook_secret_enc, iv: row.webhook_secret_iv, authTag: row.webhook_secret_tag,
  };
  if (!webhookUrl) secret = { encrypted: null, iv: null, authTag: null };
  else if (patch.rotateSecret || current.webhookSecret === null || rebound) secret = newSecret();

  getDb().prepare(`
    UPDATE chat_tasks SET
      name = ?, prompt = ?, model = ?, schedule_json = ?, timezone = ?, enabled = ?, key_hash = ?,
      webhook_url = ?, webhook_secret_enc = ?, webhook_secret_iv = ?, webhook_secret_tag = ?,
      last_webhook_status = CASE WHEN ? THEN NULL ELSE last_webhook_status END,
      last_webhook_error = CASE WHEN ? THEN NULL ELSE last_webhook_error END,
      next_run_at_ms = ?, updated_at_ms = ?
    WHERE id = ? AND owner_key_id = ?
  `).run(
    patch.name === undefined ? current.name : cleanName(patch.name),
    patch.prompt === undefined ? current.prompt : clean(patch.prompt, MAX_TASK_PROMPT_LENGTH),
    patch.model === undefined ? current.model : cleanModel(patch.model),
    JSON.stringify(schedule), timezone, enabled ? 1 : 0, keyHash,
    webhookUrl, secret.encrypted, secret.iv, secret.authTag,
    urlChanged ? 1 : 0, urlChanged ? 1 : 0,
    next, now, id, owner,
  );
  return getTask(owner, id);
}

export function deleteTask(owner: number, id: number): boolean {
  return getDb().prepare('DELETE FROM chat_tasks WHERE id = ? AND owner_key_id = ?').run(id, owner).changes > 0;
}

/** Delete every task of an owner (a client key being removed). */
export function deleteTasksOf(owner: number): number {
  return getDb().prepare('DELETE FROM chat_tasks WHERE owner_key_id = ?').run(owner).changes;
}

// ── For the runner (services/chat-task-runner.ts) ────────────────────────────

/** The enabled tasks whose time has come, the most overdue first. */
export function dueTasks(now: number, limit: number): Array<{ id: number; owner: number }> {
  return getDb().prepare(`
    SELECT id, owner_key_id AS owner FROM chat_tasks
    WHERE enabled = 1 AND next_run_at_ms IS NOT NULL AND next_run_at_ms <= ?
    ORDER BY next_run_at_ms LIMIT ?
  `).all(now, limit) as Array<{ id: number; owner: number }>;
}

export interface TaskForRun {
  owner: number;
  task: ChatTask;
  /** Hash of the key that saved the task. */
  keyHash: string;
}

/** A task by id alone, with its owner: the runner acts for that key. */
export function taskForRun(id: number): TaskForRun | null {
  const row = rowOf(id);
  return row ? { owner: row.owner_key_id, task: toTask(row), keyHash: row.key_hash } : null;
}

/** Switches a task off (its key can no longer run it). */
export function disableTask(id: number): void {
  getDb().prepare('UPDATE chat_tasks SET enabled = 0, next_run_at_ms = NULL WHERE id = ?').run(id);
}

/** Records the conversation a run created, so the task can keep only its latest ones. */
export function linkRun(taskId: number, conversationId: number): void {
  getDb().prepare('INSERT OR IGNORE INTO chat_task_runs (task_id, conversation_id) VALUES (?, ?)').run(taskId, conversationId);
}

/** The task's run conversations beyond the newest `keep`, oldest last. */
export function runsBeyond(taskId: number, keep: number): number[] {
  const rows = getDb().prepare(`
    SELECT conversation_id FROM chat_task_runs WHERE task_id = ?
    ORDER BY conversation_id DESC LIMIT -1 OFFSET ?
  `).all(taskId, keep) as Array<{ conversation_id: number }>;
  return rows.map(r => r.conversation_id);
}

/**
 * Marks a run as started. A scheduled run moves the task to its next time
 * from `now` (runs missed while the server was down collapse into this one);
 * a one-off is then done and switches off. A run asked by hand keeps the
 * schedule as it is. Until recordRun says otherwise the run counts as
 * interrupted: a restart mid-run leaves it so.
 */
export function startRun(id: number, now: number, scheduled: boolean): void {
  const row = rowOf(id);
  if (!row) return;
  let next = row.next_run_at_ms;
  let enabled = row.enabled === 1;
  if (scheduled) {
    const schedule = parseSchedule(row.schedule_json);
    next = schedule && schedule.kind === 'weekly' ? nextRunAfter(schedule, row.timezone, now) : null;
    if (next === null) enabled = false;
  }
  getDb().prepare(`
    UPDATE chat_tasks SET last_run_at_ms = ?, next_run_at_ms = ?, enabled = ?,
      last_status = 'failed', last_error = ?, last_conversation_id = NULL
    WHERE id = ?
  `).run(now, next, enabled ? 1 : 0, INTERRUPTED_MESSAGE, id);
}

export function recordRun(id: number, run: { status: RunStatus; error: string | null; conversationId: number | null }): void {
  getDb().prepare('UPDATE chat_tasks SET last_status = ?, last_error = ?, last_conversation_id = ? WHERE id = ?')
    .run(run.status, run.error ? run.error.slice(0, MAX_ERROR_LENGTH) : null, run.conversationId, id);
}

export function recordWebhook(id: number, delivery: { status: RunStatus; error: string | null }): void {
  getDb().prepare('UPDATE chat_tasks SET last_webhook_status = ?, last_webhook_error = ? WHERE id = ?')
    .run(delivery.status, delivery.error ? delivery.error.slice(0, MAX_ERROR_LENGTH) : null, id);
}
