import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../app.js';
import { initDb, getDb, setSetting } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { hashClientProfileKey, mintClientProfileKey } from '../../lib/system-prompt.js';
import { setSystemDateMode } from '../../lib/system-date.js';
import { setPublicModelName } from '../../lib/model-mask.js';
import { BRAND_MODELS_SETTING, setBrandModels } from '../../lib/brand-models.js';
import { resetProviderNameCache } from '../../lib/provider-name-redaction.js';
import { clearAllCooldowns } from '../../services/ratelimit.js';
import { resetModelFailureWindows } from '../../lib/fallback-loop.js';
import { runDueTasks, settleRuns } from '../../services/chat-task-runner.js';
import { INTERRUPTED_MESSAGE, KEEP_RUNS_PER_TASK, linkRun, MAX_TASKS_PER_KEY, startRun } from '../../services/chat-tasks.js';
import { createConversation } from '../../services/chat-store.js';
import type { WebhookPayload } from '../../services/chat-webhook.js';

// Scheduled tasks of the /chat app (/chat/api/tasks) and their runs: the
// answer lands in a new conversation of the task's key and goes to the
// webhook. The gateway runs in process with a scripted upstream.

const deliveries: Array<{ url: string; secret: string; payload: WebhookPayload }> = [];

vi.mock('../../services/chat-webhook.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../services/chat-webhook.js')>();
  return {
    ...original,
    deliverWebhook: vi.fn(async (url: string, secret: string, payload: WebhookPayload) => {
      deliveries.push({ url, secret, payload });
      return { ok: true, status: 200 };
    }),
  };
});

let server: http.Server;
let baseUrl: string;
let port: number;
let origFetch: typeof fetch;
let upstreamBodies: Array<Record<string, unknown>> = [];
let upstreamFails = false;
/** While set, the upstream answers only once it resolves. */
let upstreamGate: Promise<void> | null = null;

function sse(chunks: string[]): Response {
  const frame = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({
    id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'llama-3.3-70b-versatile',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
  const body = chunks.map((text, i) => frame(i === 0 ? { role: 'assistant', content: text } : { content: text }, null)).join('')
    + frame({}, 'stop') + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

beforeAll(() => {
  initDb(':memory:');
  server = createApp().listen(0);
  port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  origFetch = globalThis.fetch;
  const enc = encrypt('gsk_chat_tasks_test_key_123456789');
  getDb().prepare(`
    INSERT INTO api_keys (platform, label, encrypted_key, iv, auth_tag, enabled, status)
    VALUES ('groq', 'test', ?, ?, ?, 1, 'healthy')
  `).run(enc.encrypted, enc.iv, enc.authTag);
});

afterAll(() => {
  globalThis.fetch = origFetch;
  server?.close();
});

beforeEach(() => {
  setSystemDateMode('off');
  setPublicModelName('victalejo-v1');
  setBrandModels([
    { id: 'victalejo-v1', target: 'auto', description: 'Equilibrado' },
    { id: 'victalejo-profe', target: 'auto', description: 'Profesor', systemPrompt: 'Explicas como un profesor.' },
  ]);
  resetProviderNameCache();
  clearAllCooldowns();
  resetModelFailureWindows();
  upstreamBodies = [];
  upstreamFails = false;
  upstreamGate = null;
  deliveries.length = 0;
  getDb().prepare('DELETE FROM chat_tasks').run();
  getDb().prepare('DELETE FROM client_profiles').run();
  getDb().prepare('DELETE FROM chat_conversations').run();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(baseUrl)) return origFetch(input, init);
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    upstreamBodies.push(body);
    if (upstreamGate) await upstreamGate;
    if (upstreamFails) {
      return new Response(JSON.stringify({ error: { message: 'Groq: model llama-3.3-70b-versatile is overloaded' } }), {
        status: 400, headers: { 'content-type': 'application/json' },
      });
    }
    return sse(['Resumen ', 'del día']);
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  await settleRuns();
  globalThis.fetch = origFetch;
  setPublicModelName('');
  setSetting(BRAND_MODELS_SETTING, '');
});

function createClientKey(allowedModels?: string[]): { key: string; id: number } {
  const key = mintClientProfileKey();
  const { encrypted, iv, authTag } = encrypt(key);
  const result = getDb().prepare(`
    INSERT INTO client_profiles (name, token_hash, encrypted_key, iv, auth_tag, allowed_models) VALUES ('amigo', ?, ?, ?, ?, ?)
  `).run(hashClientProfileKey(key), encrypted, iv, authTag, allowedModels ? JSON.stringify(allowedModels) : null);
  return { key, id: Number(result.lastInsertRowid) };
}

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const res = await origFetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* empty */ }
  return { status: res.status, body: json };
}

const daily = { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '07:00' };

const newTask = (extra: Record<string, unknown> = {}) => ({
  name: 'Noticias',
  prompt: 'Resume las noticias de tecnología de hoy.',
  schedule: daily,
  timezone: 'America/Bogota',
  ...extra,
});

/** Makes a task due now, as the clock reaching its time would. */
function makeDue(id: number): void {
  getDb().prepare('UPDATE chat_tasks SET next_run_at_ms = ? WHERE id = ?').run(Date.now() - 1000, id);
}

describe('chat api: scheduled tasks', () => {
  it('creates, lists, edits and deletes tasks, scoped to the caller', async () => {
    const alice = createClientKey().key;
    const bob = createClientKey().key;

    const created = await call('POST', '/chat/api/tasks', alice, newTask({ timezone: 'america/bogota' }));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Noticias', timezone: 'America/Bogota', enabled: true, running: false, keyChanged: false, webhookUrl: null, webhookSecret: null });
    expect(created.body).not.toHaveProperty('keyHash');
    expect(created.body.nextRunAt).toBeGreaterThan(Date.now());
    const id = created.body.id;

    expect((await call('GET', '/chat/api/tasks', alice)).body.tasks).toHaveLength(1);
    expect((await call('GET', '/chat/api/tasks', bob)).body.tasks).toHaveLength(0);
    expect((await call('GET', `/chat/api/tasks/${id}`, bob)).status).toBe(404);
    expect((await call('PATCH', `/chat/api/tasks/${id}`, bob, { name: 'x' })).status).toBe(404);
    expect((await call('POST', `/chat/api/tasks/${id}/run`, bob)).status).toBe(404);

    const paused = await call('PATCH', `/chat/api/tasks/${id}`, alice, { enabled: false, name: 'Titulares' });
    expect(paused.body).toMatchObject({ name: 'Titulares', enabled: false, nextRunAt: null });
    const resumed = await call('PATCH', `/chat/api/tasks/${id}`, alice, { enabled: true });
    expect(resumed.body.nextRunAt).toBeGreaterThan(Date.now());

    expect((await call('DELETE', `/chat/api/tasks/${id}`, bob)).status).toBe(404);
    expect((await call('DELETE', `/chat/api/tasks/${id}`, alice)).status).toBe(204);
    expect((await call('GET', '/chat/api/tasks', alice)).body.tasks).toHaveLength(0);
  });

  it('refuses what it cannot run', async () => {
    const { key } = createClientKey(['victalejo-v1']);
    const past = { kind: 'once', date: '2020-01-01', time: '08:00' };
    expect((await call('POST', '/chat/api/tasks', key, newTask({ schedule: past }))).body.error.message).toMatch(/ya pasó/);
    expect((await call('POST', '/chat/api/tasks', key, newTask({ timezone: 'Mars/Base' }))).status).toBe(400);
    expect((await call('POST', '/chat/api/tasks', key, newTask({ schedule: { kind: 'weekly', days: [], time: '07:00' } }))).status).toBe(400);
    expect((await call('POST', '/chat/api/tasks', key, newTask({ schedule: { kind: 'weekly', days: [1], time: '25:00' } }))).status).toBe(400);
    expect((await call('POST', '/chat/api/tasks', key, newTask({ prompt: '  ' }))).status).toBe(400);
    expect((await call('POST', '/chat/api/tasks', key, newTask({ model: 'victalejo-profe' }))).status).toBe(400);
    expect((await call('POST', '/chat/api/tasks', key, newTask({ webhookUrl: 'http://hooks.example.com/x' }))).body.error.message).toMatch(/https/);
    expect((await call('POST', '/chat/api/tasks', key, newTask({ webhookUrl: 'https://192.168.1.10/x' }))).body.error.message).toMatch(/pública/);
    expect((await call('GET', '/chat/api/tasks', key)).body.tasks).toHaveLength(0);
  });

  it('caps the tasks of a key', async () => {
    const { key, id } = createClientKey();
    const insert = getDb().prepare(`
      INSERT INTO chat_tasks (owner_key_id, name, prompt, schedule_json, timezone, enabled, key_hash, created_at_ms, updated_at_ms)
      VALUES (?, 'x', 'y', '{"kind":"weekly","days":[1],"time":"07:00"}', 'UTC', 0, 'h', 1, 1)
    `);
    for (let i = 0; i < MAX_TASKS_PER_KEY; i++) insert.run(id);
    expect((await call('POST', '/chat/api/tasks', key, newTask())).status).toBe(409);
  });

  it('issues a webhook secret, keeps it across edits and rotates it on request', async () => {
    const { key } = createClientKey();
    const created = await call('POST', '/chat/api/tasks', key, newTask({ webhookUrl: 'https://hooks.example.com/in' }));
    const secret = created.body.webhookSecret;
    expect(secret).toMatch(/^whsec_/);
    const stored = getDb().prepare('SELECT webhook_secret_enc FROM chat_tasks WHERE id = ?').get(created.body.id) as { webhook_secret_enc: string };
    expect(stored.webhook_secret_enc).not.toContain(secret.slice(6));

    const renamed = await call('PATCH', `/chat/api/tasks/${created.body.id}`, key, { name: 'Otra' });
    expect(renamed.body.webhookSecret).toBe(secret);
    const rotated = await call('PATCH', `/chat/api/tasks/${created.body.id}`, key, { rotateSecret: true });
    expect(rotated.body.webhookSecret).toMatch(/^whsec_/);
    expect(rotated.body.webhookSecret).not.toBe(secret);
    const removed = await call('PATCH', `/chat/api/tasks/${created.body.id}`, key, { webhookUrl: null });
    expect(removed.body).toMatchObject({ webhookUrl: null, webhookSecret: null });
  });

  it('runs a task now: a new conversation with the answer, and the webhook', async () => {
    const { key } = createClientKey();
    const created = await call('POST', '/chat/api/tasks', key, newTask({ webhookUrl: 'https://hooks.example.com/in' }));
    const nextRunAt = created.body.nextRunAt;

    const started = await call('POST', `/chat/api/tasks/${created.body.id}/run`, key);
    expect(started.status).toBe(202);
    await settleRuns();

    const task = (await call('GET', `/chat/api/tasks/${created.body.id}`, key)).body;
    expect(task).toMatchObject({ lastStatus: 'ok', lastError: null, running: false, lastWebhookStatus: 'ok', nextRunAt });
    const conv = (await call('GET', `/chat/api/conversations/${task.lastConversationId}`, key)).body;
    expect(conv.title).toMatch(/^Noticias · /);
    expect(conv.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ['user', 'Resume las noticias de tecnología de hoy.'],
      ['assistant', 'Resumen del día'],
    ]);

    // The model is told it runs unattended, and when.
    const system = (upstreamBodies[0].messages as Array<{ role: string; content: string }>)[0];
    expect(system.role).toBe('system');
    expect(system.content).toMatch(/tarea programada/);
    expect(system.content).toMatch(/America\/Bogota/);

    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].url).toBe('https://hooks.example.com/in');
    expect(deliveries[0].secret).toBe(task.webhookSecret);
    expect(deliveries[0].payload).toMatchObject({
      type: 'task.run',
      task: { id: task.id, name: 'Noticias' },
      run: { status: 'ok', conversationId: task.lastConversationId },
      answer: 'Resumen del día',
      error: null,
    });
  });

  it('runs due tasks on schedule and moves them to their next time', async () => {
    const { key } = createClientKey();
    const repeating = (await call('POST', '/chat/api/tasks', key, newTask())).body;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const once = (await call('POST', '/chat/api/tasks', key, newTask({ name: 'Recordatorio', schedule: { kind: 'once', date: tomorrow, time: '09:00' } }))).body;
    const paused = (await call('POST', '/chat/api/tasks', key, newTask({ name: 'Pausada', enabled: false }))).body;
    makeDue(repeating.id);
    makeDue(once.id);

    // One run at a time per key: the second waits for the next tick.
    runDueTasks(Date.now(), port);
    await settleRuns();
    expect((await call('GET', '/chat/api/conversations', key)).body.conversations).toHaveLength(1);
    runDueTasks(Date.now(), port);
    await settleRuns();

    const tasks = (await call('GET', '/chat/api/tasks', key)).body.tasks as Array<Record<string, any>>;
    const byId = new Map(tasks.map(t => [t.id, t]));
    expect(byId.get(repeating.id)).toMatchObject({ lastStatus: 'ok', enabled: true });
    expect(byId.get(repeating.id)!.nextRunAt).toBeGreaterThan(Date.now());
    // A one-off is done once it ran.
    expect(byId.get(once.id)).toMatchObject({ lastStatus: 'ok', enabled: false, nextRunAt: null });
    expect(byId.get(paused.id)).toMatchObject({ lastRunAt: null });
    expect((await call('GET', '/chat/api/conversations', key)).body.conversations).toHaveLength(2);

    // Nothing is due any more.
    runDueTasks(Date.now(), port);
    await settleRuns();
    expect((await call('GET', '/chat/api/conversations', key)).body.conversations).toHaveLength(2);
  });

  it('records a failed run in the conversation and on the task', async () => {
    const { key } = createClientKey();
    const task = (await call('POST', '/chat/api/tasks', key, newTask())).body;
    upstreamFails = true;
    await call('POST', `/chat/api/tasks/${task.id}/run`, key);
    await settleRuns();

    const after = (await call('GET', `/chat/api/tasks/${task.id}`, key)).body;
    expect(after.lastStatus).toBe('failed');
    expect(after.lastError).toBeTruthy();
    const conv = (await call('GET', `/chat/api/conversations/${after.lastConversationId}`, key)).body;
    expect(conv.messages.at(-1)).toMatchObject({ role: 'assistant', isError: true });
  });

  it('does not run for a key that was disabled', async () => {
    const { key, id } = createClientKey();
    const task = (await call('POST', '/chat/api/tasks', key, newTask())).body;
    getDb().prepare('UPDATE client_profiles SET enabled = 0 WHERE id = ?').run(id);
    makeDue(task.id);
    runDueTasks(Date.now(), port);
    await settleRuns();

    const row = getDb().prepare('SELECT enabled, last_status, last_error, last_conversation_id FROM chat_tasks WHERE id = ?').get(task.id) as Record<string, unknown>;
    expect(row).toMatchObject({ enabled: 0, last_status: 'failed', last_conversation_id: null });
    expect(String(row.last_error)).toMatch(/llave/);
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM chat_conversations').get()).toEqual({ n: 0 });
  });

  it('stops a task once its key was regenerated, until the new key saves it', async () => {
    const { key, id } = createClientKey();
    const task = (await call('POST', '/chat/api/tasks', key, newTask({ webhookUrl: 'https://hooks.example.com/in' }))).body;
    const regenerated = mintClientProfileKey();
    const { encrypted, iv, authTag } = encrypt(regenerated);
    getDb().prepare('UPDATE client_profiles SET token_hash = ?, encrypted_key = ?, iv = ?, auth_tag = ? WHERE id = ?')
      .run(hashClientProfileKey(regenerated), encrypted, iv, authTag, id);
    makeDue(task.id);
    runDueTasks(Date.now(), port);
    await settleRuns();

    const stopped = (await call('GET', `/chat/api/tasks/${task.id}`, regenerated)).body;
    expect(stopped).toMatchObject({ enabled: false, nextRunAt: null, lastStatus: 'failed', keyChanged: true });
    expect(stopped.lastError).toMatch(/llave de acceso cambió/);
    expect(deliveries).toHaveLength(0);
    expect(upstreamBodies).toHaveLength(0);

    // Turned on by the new key: the webhook the old key set goes away.
    const resumed = (await call('PATCH', `/chat/api/tasks/${task.id}`, regenerated, { enabled: true })).body;
    expect(resumed).toMatchObject({ enabled: true, webhookUrl: null, webhookSecret: null, keyChanged: false });
    await call('POST', `/chat/api/tasks/${task.id}/run`, regenerated);
    await settleRuns();
    expect((await call('GET', `/chat/api/tasks/${task.id}`, regenerated)).body.lastStatus).toBe('ok');
    expect(deliveries).toHaveLength(0);
  });

  it('gives a webhook kept across a key change a new secret', async () => {
    const { key, id } = createClientKey();
    const task = (await call('POST', '/chat/api/tasks', key, newTask({ webhookUrl: 'https://hooks.example.com/in' }))).body;
    const regenerated = mintClientProfileKey();
    const { encrypted, iv, authTag } = encrypt(regenerated);
    getDb().prepare('UPDATE client_profiles SET token_hash = ?, encrypted_key = ?, iv = ?, auth_tag = ? WHERE id = ?')
      .run(hashClientProfileKey(regenerated), encrypted, iv, authTag, id);

    const saved = (await call('PATCH', `/chat/api/tasks/${task.id}`, regenerated, { webhookUrl: 'https://hooks.example.com/in' })).body;
    expect(saved.webhookUrl).toBe('https://hooks.example.com/in');
    expect(saved.webhookSecret).toMatch(/^whsec_/);
    expect(saved.webhookSecret).not.toBe(task.webhookSecret);
    // Later edits by the same key keep it.
    expect((await call('PATCH', `/chat/api/tasks/${task.id}`, regenerated, { name: 'Otra' })).body.webhookSecret).toBe(saved.webhookSecret);
  });

  it('runs one task of a key at a time', async () => {
    const { key } = createClientKey();
    const first = (await call('POST', '/chat/api/tasks', key, newTask())).body;
    const second = (await call('POST', '/chat/api/tasks', key, newTask({ name: 'Otra' }))).body;
    let open!: () => void;
    upstreamGate = new Promise(resolve => { open = resolve; });
    expect((await call('POST', `/chat/api/tasks/${first.id}/run`, key)).status).toBe(202);
    expect((await call('POST', `/chat/api/tasks/${first.id}/run`, key)).status).toBe(409);
    const refused = await call('POST', `/chat/api/tasks/${second.id}/run`, key);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/otra tarea en curso/);
    // Another key is not held up.
    const other = createClientKey().key;
    const theirs = (await call('POST', '/chat/api/tasks', other, newTask())).body;
    expect((await call('POST', `/chat/api/tasks/${theirs.id}/run`, other)).status).toBe(202);
    open();
    await settleRuns();
  });

  it('counts a run as interrupted until it finishes', async () => {
    const { key } = createClientKey();
    const task = (await call('POST', '/chat/api/tasks', key, newTask())).body;
    startRun(task.id, Date.now(), false);
    expect((await call('GET', `/chat/api/tasks/${task.id}`, key)).body).toMatchObject({
      lastStatus: 'failed', lastError: INTERRUPTED_MESSAGE, lastConversationId: null,
    });
  });

  it('keeps the latest conversations of a task', async () => {
    const { key, id } = createClientKey();
    const task = (await call('POST', '/chat/api/tasks', key, newTask())).body;
    const old: number[] = [];
    for (let i = 0; i < KEEP_RUNS_PER_TASK; i++) {
      const conv = createConversation(id, { title: `Noticias ${i}` });
      linkRun(task.id, conv.id);
      old.push(conv.id);
    }
    const mine = createConversation(id, { title: 'Mía' });
    await call('POST', `/chat/api/tasks/${task.id}/run`, key);
    await settleRuns();

    const ids = ((await call('GET', '/chat/api/conversations', key)).body.conversations as Array<{ id: number }>).map(c => c.id);
    expect(ids).toHaveLength(KEEP_RUNS_PER_TASK + 1);
    expect(ids).not.toContain(old[0]);
    expect(ids).toContain(old[1]);
    expect(ids).toContain(mine.id);
  });

  it('forgets the last result when its conversation is deleted', async () => {
    const { key } = createClientKey();
    const task = (await call('POST', '/chat/api/tasks', key, newTask())).body;
    await call('POST', `/chat/api/tasks/${task.id}/run`, key);
    await settleRuns();
    const ran = (await call('GET', `/chat/api/tasks/${task.id}`, key)).body;
    await call('DELETE', `/chat/api/conversations/${ran.lastConversationId}`, key);
    expect((await call('GET', `/chat/api/tasks/${task.id}`, key)).body.lastConversationId).toBeNull();
  });
});
