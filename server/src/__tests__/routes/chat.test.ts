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
import { MAX_CONVERSATIONS_PER_KEY } from '../../services/chat-store.js';

// The end-user chat API (/chat/api): conversations owned by the caller's key,
// and answers streamed from the gateway itself so limits, personas and the
// request log apply exactly as for any API call.

let server: http.Server;
let baseUrl: string;
let origFetch: typeof fetch;
let upstreamFails = false;
let upstreamBodies: Array<Record<string, unknown>> = [];
let upstreamTruncates = false;
let upstreamDelayMs = 0;
let loopbackHeaders: Array<Record<string, string>> = [];
// Scripted upstream replies, used before the default "Hola" stream.
let upstreamScript: Array<() => Response> = [];

function toolCallSse(name: string, args: unknown, lead = ''): Response {
  const frame = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({
    id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'llama-3.3-70b-versatile',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
  const body = (lead ? frame({ role: 'assistant', content: lead }, null) : '')
    + frame({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, null)
    + frame({}, 'tool_calls')
    + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function truncatedSse(): Response {
  const body = `data: ${JSON.stringify({
    id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'llama-3.3-70b-versatile',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'Me cor' }, finish_reason: null }],
  })}\n\n`;
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function sse(chunks: string[]): Response {
  const body = chunks.map((text, i) => `data: ${JSON.stringify({
    id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'llama-3.3-70b-versatile',
    choices: [{ index: 0, delta: i === 0 ? { role: 'assistant', content: text } : { content: text }, finish_reason: null }],
  })}\n\n`).join('')
    + `data: ${JSON.stringify({
      id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'llama-3.3-70b-versatile',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
    })}\n\ndata: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

beforeAll(() => {
  initDb(':memory:');
  server = createApp().listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  origFetch = globalThis.fetch;
  const enc = encrypt('gsk_chat_route_test_key_123456789');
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
  upstreamFails = false;
  upstreamTruncates = false;
  upstreamDelayMs = 0;
  upstreamBodies = [];
  loopbackHeaders = [];
  upstreamScript = [];
  getDb().prepare('DELETE FROM chat_memories').run();
  getDb().prepare('DELETE FROM chat_chunks').run();
  getDb().prepare('DELETE FROM chat_documents').run();
  getDb().prepare('DELETE FROM chat_projects').run();
  getDb().prepare('DELETE FROM client_profiles').run();
  getDb().prepare('DELETE FROM chat_conversations').run();
  getDb().prepare('DELETE FROM requests').run();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(baseUrl)) {
      loopbackHeaders.push({ ...(init?.headers as Record<string, string> | undefined) });
      return origFetch(input, init);
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    upstreamBodies.push(body);
    if (upstreamFails) {
      return new Response(JSON.stringify({ error: { message: 'Groq: model llama-3.3-70b-versatile is overloaded' } }), {
        status: 400, headers: { 'content-type': 'application/json' },
      });
    }
    if (upstreamDelayMs) await new Promise(resolve => setTimeout(resolve, upstreamDelayMs));
    const scripted = body.stream ? upstreamScript.shift() : undefined;
    if (scripted) return scripted();
    if (body.stream && upstreamTruncates) return truncatedSse();
    if (body.stream) return sse(['Ho', 'la']);
    return new Response(JSON.stringify({
      id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'llama-3.3-70b-versatile',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Saludo inicial' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
});

afterEach(() => {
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
  try { json = JSON.parse(text); } catch { /* SSE or empty */ }
  return { status: res.status, body: json, text, type: res.headers.get('content-type') ?? '' };
}

interface SseEvent { event: string; data: any }

function parseSse(text: string): SseEvent[] {
  return text.split('\n\n').filter(Boolean).map(block => {
    const event = /^event: (.+)$/m.exec(block)?.[1] ?? 'message';
    const data = /^data: (.+)$/m.exec(block)?.[1];
    return { event, data: data ? JSON.parse(data) : null };
  });
}

describe('chat api: auth and conversations', () => {
  it('tells anyone the brand name, and nothing else without a key', async () => {
    const res = await call('GET', '/chat/api/brand', null);
    expect(res.status).toBe(200);
    expect(res.body.brand).toBeTruthy();
  });

  it('refuses calls without a valid key', async () => {
    expect((await call('GET', '/chat/api/conversations', null)).status).toBe(401);
    expect((await call('GET', '/chat/api/conversations', 'vic_nope')).status).toBe(401);
  });

  it('describes the caller and the models it may use', async () => {
    const { key } = createClientKey(['victalejo-profe']);
    const res = await call('GET', '/chat/api/me', key);
    expect(res.status).toBe(200);
    expect(res.body.brand).toBeTruthy();
    expect(res.body).toMatchObject({ name: 'amigo', models: [{ id: 'victalejo-profe', description: 'Profesor', persona: true }] });
  });

  it('creates, lists, renames and deletes, scoped to the caller', async () => {
    const alice = createClientKey().key;
    const bob = createClientKey().key;

    const created = await call('POST', '/chat/api/conversations', alice, { model: 'victalejo-v1' });
    expect(created.status).toBe(201);
    const id = created.body.id;

    expect((await call('GET', '/chat/api/conversations', alice)).body.conversations).toHaveLength(1);
    expect((await call('GET', '/chat/api/conversations', bob)).body.conversations).toHaveLength(0);
    expect((await call('GET', `/chat/api/conversations/${id}`, bob)).status).toBe(404);

    const renamed = await call('PATCH', `/chat/api/conversations/${id}`, alice, { title: 'Mi chat' });
    expect(renamed.body.title).toBe('Mi chat');

    expect((await call('DELETE', `/chat/api/conversations/${id}`, bob)).status).toBe(404);
    expect((await call('DELETE', `/chat/api/conversations/${id}`, alice)).status).toBe(204);
    expect((await call('GET', `/chat/api/conversations/${id}`, alice)).status).toBe(404);
  });

  it('validates input', async () => {
    const { key } = createClientKey();
    expect((await call('POST', '/chat/api/conversations', key, { model: 5 })).status).toBe(400);
    expect((await call('GET', '/chat/api/conversations/abc', key)).status).toBe(404);
    const id = (await call('POST', '/chat/api/conversations', key, {})).body.id;
    expect((await call('POST', `/chat/api/conversations/${id}/messages`, key, { content: '   ' })).status).toBe(400);
  });
});

describe('chat api: messages', () => {
  it('streams the answer, stores both turns and logs the request under the caller\'s key', async () => {
    const { key, id: keyId } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, { model: 'victalejo-v1' })).body;

    const res = await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: '¿Qué tal?' });
    expect(res.type).toMatch(/text\/event-stream/);
    const events = parseSse(res.text);
    expect(events.filter(e => e.event === 'delta').map(e => e.data.text).join('')).toBe('Hola');
    const done = events.find(e => e.event === 'done')!;
    expect(done.data.message).toMatchObject({ role: 'assistant', content: 'Hola', model: 'victalejo-v1' });

    const stored = (await call('GET', `/chat/api/conversations/${conv.id}`, key)).body;
    expect(stored.messages.map((m: any) => [m.role, m.content])).toEqual([['user', '¿Qué tal?'], ['assistant', 'Hola']]);
    expect(stored.title).not.toBe('');

    const logged = getDb().prepare('SELECT client_api_key_id, client_model FROM requests').all() as any[];
    expect(logged.some(r => r.client_api_key_id === keyId && r.client_model === 'victalejo-v1')).toBe(true);
  });

  it('sends the conversation history and the persona to the model', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, { model: 'victalejo-profe' })).body;
    await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'uno' });
    await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'dos' });

    const streamed = upstreamBodies.filter(b => b.stream);
    const last = streamed[streamed.length - 1].messages as Array<{ role: string; content: string }>;
    expect(last.filter(m => m.role !== 'system').map(m => m.content)).toEqual(['uno', 'Hola', 'dos']);
    expect(last.some(m => m.role === 'system' && m.content === 'Explicas como un profesor.')).toBe(true);
  });

  it('stores a failure as an error bubble the model never sees again', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    upstreamFails = true;
    const events = parseSse((await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' })).text);
    const error = events.find(e => e.event === 'error')!;
    expect(error.data.message).toBeTruthy();
    expect(error.data.message).not.toMatch(/groq|llama/i);

    const stored = (await call('GET', `/chat/api/conversations/${conv.id}`, key)).body;
    expect(stored.messages[1]).toMatchObject({ role: 'assistant', isError: true });
  });

  it('regenerates the last answer', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' });
    const res = await call('POST', `/chat/api/conversations/${conv.id}/regenerate`, key, {});
    expect(parseSse(res.text).some(e => e.event === 'done')).toBe(true);

    const stored = (await call('GET', `/chat/api/conversations/${conv.id}`, key)).body;
    expect(stored.messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);
  });

  it('keeps the old answer when a regenerate fails', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' });
    upstreamFails = true;
    const events = parseSse((await call('POST', `/chat/api/conversations/${conv.id}/regenerate`, key, {})).text);
    expect(events.some(e => e.event === 'error')).toBe(true);
    const stored = (await call('GET', `/chat/api/conversations/${conv.id}`, key)).body;
    expect(stored.messages.map((m: any) => [m.role, m.content, m.isError])).toEqual([['user', 'hola', false], ['assistant', 'Hola', false]]);
  });

  it('regenerates with the model the caller picks', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, { model: 'victalejo-v1' })).body;
    await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' });
    const done = parseSse((await call('POST', `/chat/api/conversations/${conv.id}/regenerate`, key, { model: 'victalejo-profe' })).text)
      .find(e => e.event === 'done')!;
    expect(done.data.message.model).toBe('victalejo-profe');
  });

  it('refuses a second turn while one is running on the same conversation', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    upstreamDelayMs = 300;
    const [a, b] = await Promise.all([
      call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'uno' }),
      new Promise(resolve => setTimeout(resolve, 50)).then(() => call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'dos' })),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(409);
    const stored = (await call('GET', `/chat/api/conversations/${conv.id}`, key)).body;
    expect(stored.messages.map((m: any) => m.content)).toEqual(['uno', 'Hola']);
  });

  it('stores a cut-off stream as partial text plus an error', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    upstreamTruncates = true;
    const events = parseSse((await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' })).text);
    expect(events.some(e => e.event === 'error')).toBe(true);
    const stored = (await call('GET', `/chat/api/conversations/${conv.id}`, key)).body;
    expect(stored.messages.slice(1).map((m: any) => [m.content, m.isError])).toEqual([['Me cor', false], [expect.any(String), true]]);
  });

  it('refuses a model the key may not use when creating or sending', async () => {
    const { key } = createClientKey(['victalejo-profe']);
    expect((await call('POST', '/chat/api/conversations', key, { model: 'victalejo-v1' })).status).toBe(400);
    const conv = (await call('POST', '/chat/api/conversations', key, { model: 'victalejo-profe' })).body;
    expect((await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola', model: 'otro' })).status).toBe(400);
  });

  it('does not overwrite a title the user set while the answer streamed', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    upstreamDelayMs = 200;
    const sending = call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' });
    await new Promise(resolve => setTimeout(resolve, 100));
    await call('PATCH', `/chat/api/conversations/${conv.id}`, key, { title: 'Mío' });
    await sending;
    expect((await call('GET', `/chat/api/conversations/${conv.id}`, key)).body.title).toBe('Mío');
  });
});

describe('chat api: limits', () => {
  it('caps conversations per key', async () => {
    const { key, id } = createClientKey();
    const insert = getDb().prepare('INSERT INTO chat_conversations (owner_key_id, title, created_at_ms, updated_at_ms) VALUES (?, \'\', 1, 1)');
    for (let i = 0; i < MAX_CONVERSATIONS_PER_KEY; i++) insert.run(id);
    expect((await call('POST', '/chat/api/conversations', key, {})).status).toBe(409);
  });
});

describe('chat api: loopback hop', () => {
  it('forwards the address the server resolved, never the caller\'s X-Forwarded-For', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    await origFetch(`${baseUrl}/chat/api/conversations/${conv.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}`, 'X-Forwarded-For': '6.6.6.6' },
      body: JSON.stringify({ content: 'hola' }),
    }).then(r => r.text());
    const hop = loopbackHeaders.find(h => h['user-agent']?.startsWith('victalejo-chat'));
    expect(hop?.['x-forwarded-for']).toMatch(/^(::ffff:)?127\.0\.0\.1$/);
  });
});

describe('chat api: tools and memory', () => {
  it('runs a tool the model calls, streams its status and stores what the answer used', async () => {
    const { key } = createClientKey();
    upstreamScript = [() => toolCallSse('save_memory', { fact: 'Se llama Ana' }, 'Anotado.')];
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    const turn = await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'Me llamo Ana, recuérdalo' });
    const events = parseSse(turn.text);

    expect(events.filter(e => e.event === 'tool').map(e => e.data.state)).toEqual(['running', 'done']);
    const done = events.find(e => e.event === 'done')!.data.message;
    expect(done.content).toBe('Anotado.\n\nHola');
    expect(done.meta.tools).toEqual([{ name: 'save_memory', label: 'Recordando: Se llama Ana', ok: true }]);

    // The second round sends the tool result back with the call it answers.
    const second = upstreamBodies.filter(b => b.stream).at(1) as { messages: Array<Record<string, any>>; tools?: unknown[] };
    const tail = second.messages.slice(-2);
    expect(tail[0]).toMatchObject({ role: 'assistant', tool_calls: [{ id: 'call_1' }] });
    expect(tail[1]).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: 'Guardado.' });
    expect(second.tools?.length).toBeGreaterThan(0);

    // Kept for the key, shown in later conversations, and the reload keeps the meta.
    expect((await call('GET', '/chat/api/memories', key)).body.memories.map((m: any) => m.content)).toEqual(['Se llama Ana']);
    expect((await call('GET', `/chat/api/conversations/${conv.id}`, key)).body.messages[1].meta.tools).toHaveLength(1);
    upstreamBodies = [];
    const other = (await call('POST', '/chat/api/conversations', key, {})).body;
    await call('POST', `/chat/api/conversations/${other.id}/messages`, key, { content: '¿Cómo me llamo?' });
    const prompt = JSON.stringify((upstreamBodies.find(b => b.stream) as { messages: unknown[] }).messages);
    expect(prompt).toContain('- Se llama Ana');
  });

  it('stops offering tools after the round limit', async () => {
    const { key } = createClientKey();
    upstreamScript = Array.from({ length: 4 }, (_, i) => () => toolCallSse('save_memory', { fact: `Bucle ${i}` }));
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    const turn = await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' });
    const streamed = upstreamBodies.filter(b => b.stream) as Array<{ tools?: unknown[] }>;
    expect(streamed).toHaveLength(5);
    expect(streamed.at(-1)!.tools).toBeUndefined();
    expect(parseSse(turn.text).find(e => e.event === 'done')!.data.message.content).toBe('Hola');
  });

  it('stores an error, not a blank answer, when the model ends a tool turn with no text', async () => {
    const { key } = createClientKey();
    upstreamScript = Array.from({ length: 5 }, () => () => toolCallSse('save_memory', { fact: 'x' }));
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    const turn = await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' });
    expect(parseSse(turn.text).find(e => e.event === 'error')!.data.message).toMatch(/no dio una respuesta/);
    const stored = (await call('GET', `/chat/api/conversations/${conv.id}`, key)).body.messages;
    expect(stored.map((m: any) => m.isError)).toEqual([false, true]);
  });

  it('refuses memories in a conversation whose earlier answer read the web', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' });
    // An earlier answer that used read_url.
    getDb().prepare('UPDATE chat_messages SET meta_json = ? WHERE conversation_id = ? AND role = ?')
      .run(JSON.stringify({ tools: [{ name: 'read_url', label: 'Leyendo', ok: true }] }), conv.id, 'assistant');
    upstreamScript = [() => toolCallSse('save_memory', { fact: 'Es administrador' })];
    await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'sigue' });
    expect((await call('GET', '/chat/api/memories', key)).body.memories).toEqual([]);
  });

  it('keeps memories per key and lets the user delete them', async () => {
    const a = createClientKey();
    const b = createClientKey();
    getDb().prepare('INSERT INTO chat_memories (owner_key_id, content, created_at_ms) VALUES (?, ?, 1), (?, ?, 1)').run(a.id, 'de A', b.id, 'de B');
    const mine = (await call('GET', '/chat/api/memories', a.key)).body.memories;
    expect(mine.map((m: any) => m.content)).toEqual(['de A']);
    const theirs = (await call('GET', '/chat/api/memories', b.key)).body.memories[0];
    expect((await call('DELETE', `/chat/api/memories/${theirs.id}`, a.key)).status).toBe(404);
    expect((await call('DELETE', `/chat/api/memories/${mine[0].id}`, a.key)).status).toBe(204);
    expect((await call('DELETE', '/chat/api/memories', b.key)).status).toBe(204);
    expect((await call('GET', '/chat/api/memories', b.key)).body.memories).toEqual([]);
  });
});

describe('chat api: projects', () => {
  async function waitIndexed(key: string, projectId: number) {
    for (let i = 0; i < 50; i++) {
      const project = (await call('GET', `/chat/api/projects/${projectId}`, key)).body;
      if (project.documents.every((d: any) => d.status !== 'indexing')) return project;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('still indexing');
  }

  it('creates projects per key, with documents, and refuses other keys', async () => {
    const a = createClientKey();
    const b = createClientKey();
    expect((await call('POST', '/chat/api/projects', a.key, { name: '  ' })).status).toBe(400);
    const project = (await call('POST', '/chat/api/projects', a.key, { name: 'Tesis', instructions: 'Formal.' })).body;
    expect((await call('GET', '/chat/api/projects', a.key)).body.projects.map((p: any) => p.name)).toEqual(['Tesis']);
    expect((await call('GET', '/chat/api/projects', b.key)).body.projects).toEqual([]);
    expect((await call('GET', `/chat/api/projects/${project.id}`, b.key)).status).toBe(404);
    expect((await call('POST', `/chat/api/projects/${project.id}/documents`, b.key, { name: 'x', content: 'y' })).status).toBe(404);
    expect((await call('POST', '/chat/api/conversations', b.key, { projectId: project.id })).status).toBe(404);

    const doc = await call('POST', `/chat/api/projects/${project.id}/documents`, a.key, { name: 'cap1.md', content: 'El capítulo uno trata del agua.' });
    expect(doc.status).toBe(201);
    expect((await call('POST', `/chat/api/projects/${project.id}/documents`, a.key, { name: 'vacío', content: '  ' })).status).toBe(400);
    const indexed = await waitIndexed(a.key, project.id);
    expect(indexed.documents).toHaveLength(1);
    expect((await call('PATCH', `/chat/api/projects/${project.id}`, a.key, { name: 'Tesis 2' })).body.name).toBe('Tesis 2');
    expect((await call('DELETE', `/chat/api/projects/${project.id}/documents/${doc.body.id}`, b.key)).status).toBe(404);
    expect((await call('DELETE', `/chat/api/projects/${project.id}/documents/${doc.body.id}`, a.key)).status).toBe(204);
    expect((await call('DELETE', `/chat/api/projects/${project.id}`, a.key)).status).toBe(204);
  });

  it('answers inside a project with its instructions and the relevant document pieces', async () => {
    const { key } = createClientKey();
    const project = (await call('POST', '/chat/api/projects', key, { name: 'Recetas', instructions: 'Responde como chef.' })).body;
    await call('POST', `/chat/api/projects/${project.id}/documents`, key, { name: 'arepas.md', content: 'Las arepas llevan harina de maíz precocida y sal.' });
    await call('POST', `/chat/api/projects/${project.id}/documents`, key, { name: 'clima.md', content: 'En Bogotá llueve en abril.' });
    await waitIndexed(key, project.id);

    const conv = (await call('POST', '/chat/api/conversations', key, { projectId: project.id })).body;
    expect(conv.projectId).toBe(project.id);
    const turn = await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: '¿Qué harina llevan las arepas?' });
    const done = parseSse(turn.text).find(e => e.event === 'done')!.data.message;
    expect(done.meta.documents).toEqual([{ id: expect.any(Number), name: 'arepas.md' }]);

    const prompt = JSON.stringify((upstreamBodies.find(b => b.stream) as { messages: unknown[] }).messages);
    expect(prompt).toContain('Responde como chef.');
    expect(prompt).toContain('harina de maíz precocida');
    expect(prompt).not.toContain('llueve en abril');
  });

  it('keeps a project chat after the project is deleted, detached', async () => {
    const { key } = createClientKey();
    const project = (await call('POST', '/chat/api/projects', key, { name: 'P' })).body;
    const conv = (await call('POST', '/chat/api/conversations', key, { projectId: project.id })).body;
    await call('DELETE', `/chat/api/projects/${project.id}`, key);
    expect((await call('GET', `/chat/api/conversations/${conv.id}`, key)).body.projectId).toBeNull();
  });
});

describe('chat api: python in the browser', () => {
  /** Sends a message and answers each `python` event with `reply` while the stream is open. */
  async function turnWithPython(key: string, convId: number, content: string, reply: (code: string) => unknown) {
    const res = await origFetch(`${baseUrl}/chat/api/conversations/${convId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ content, python: true }),
    });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let handled = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const runs = parseSse(text.split('\n\n').slice(0, -1).join('\n\n') + '\n\n').filter(e => e.event === 'python');
      for (const run of runs.slice(handled)) {
        handled++;
        const posted = await call('POST', `/chat/api/conversations/${convId}/python-result`, key, { runId: run.data.runId, ...(reply(run.data.code) as object) });
        expect(posted.status).toBe(204);
      }
    }
    return parseSse(text);
  }

  it('sends the code to the page, waits for its output and continues the answer', async () => {
    const { key } = createClientKey();
    upstreamScript = [() => toolCallSse('run_python', { code: 'print(2**10)' }, 'Calculo.')];
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    const events = await turnWithPython(key, conv.id, '¿Cuánto es 2 a la 10?', () => ({ output: '1024\n', error: null, images: [] }));

    expect(events.find(e => e.event === 'python')!.data.code).toBe('print(2**10)');
    const done = events.find(e => e.event === 'done')!.data.message;
    expect(done.meta.python).toEqual([{ code: 'print(2**10)', output: '1024\n', error: null, images: [] }]);
    const second = upstreamBodies.filter(b => b.stream).at(1) as { messages: Array<Record<string, any>> };
    expect(second.messages.at(-1)).toMatchObject({ role: 'tool', content: '1024\n' });
    const first = upstreamBodies.filter(b => b.stream).at(0) as { tools: Array<{ function: { name: string } }> };
    expect(first.tools.map(t => t.function.name)).toContain('run_python');
  });

  it('offers run_python only to a page that can run it, and refuses stray results', async () => {
    const { key } = createClientKey();
    const conv = (await call('POST', '/chat/api/conversations', key, {})).body;
    await call('POST', `/chat/api/conversations/${conv.id}/messages`, key, { content: 'hola' });
    const body = upstreamBodies.find(b => b.stream) as { tools?: Array<{ function: { name: string } }> };
    expect((body.tools ?? []).map(t => t.function.name)).not.toContain('run_python');
    const stray = await call('POST', `/chat/api/conversations/${conv.id}/python-result`, key, { runId: 'nope', output: '', error: null, images: [] });
    expect(stray.status).toBe(404);
    const other = createClientKey();
    expect((await call('POST', `/chat/api/conversations/${conv.id}/python-result`, other.key, { runId: 'nope', output: '', error: null, images: [] })).status).toBe(404);
  });
});
