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
