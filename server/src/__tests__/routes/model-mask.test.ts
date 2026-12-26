import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { hashClientProfileKey, mintClientProfileKey } from '../../lib/system-prompt.js';
import { setSystemDateMode } from '../../lib/system-date.js';
import { setPublicModelName } from '../../lib/model-mask.js';
import { mintDashboardToken } from '../helpers/auth.js';

let server: http.Server;
let baseUrl: string;
let dashToken: string;
let apiKey: string;
let origFetch: typeof fetch;
let capturedBodies: Array<Record<string, any>>;

beforeAll(async () => {
  initDb(':memory:');
  const app = createApp();
  server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
  dashToken = mintDashboardToken();
  apiKey = getUnifiedApiKey();
  origFetch = globalThis.fetch;

  // Register one enabled Groq key so /v1/chat/completions and /v1/messages can route.
  const enc = encrypt('gsk_model_mask_test_key_1234567');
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
  setPublicModelName('');
  capturedBodies = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(baseUrl)) return origFetch(input, init);
    const sent = JSON.parse(String(init?.body ?? '{}'));
    capturedBodies.push(sent);
    if (sent.stream) {
      const chunk = (delta: Record<string, unknown>, finish: string | null) => `data: ${JSON.stringify({
        id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'llama-3.3-70b-versatile',
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`;
      return new Response(
        chunk({ role: 'assistant', content: 'hola' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    }
    return new Response(
      JSON.stringify({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: 'llama-3.3-70b-versatile',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = origFetch;
});

async function apiJson(method: string, path: string, body?: unknown, token = dashToken) {
  const res = await origFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
}

async function rawPost(path: string, body: unknown, headers: Record<string, string>) {
  return origFetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

const ROUTING_HEADERS = ['x-routed-via', 'x-provider', 'x-model', 'x-fallback-trail', 'x-fallback-attempts'];

describe('Public model name', () => {
  it('reads, updates and validates /api/settings/public-model-name', async () => {
    expect(await apiJson('GET', '/api/settings/public-model-name')).toEqual({ status: 200, body: { name: '' } });
    expect(await apiJson('PUT', '/api/settings/public-model-name', { name: ' victalejo-v1 ' }))
      .toEqual({ status: 200, body: { name: 'victalejo-v1' } });
    expect((await apiJson('PUT', '/api/settings/public-model-name', { name: '<script>' })).status).toBe(400);
    expect((await apiJson('PUT', '/api/settings/public-model-name', { name: 'x'.repeat(81) })).status).toBe(400);
    expect((await apiJson('PUT', '/api/settings/public-model-name', { name: 'hijack' }, apiKey)).status).toBe(401);
  });

  it('shows the real model while unset', async () => {
    const res = await rawPost('/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
      { Authorization: `Bearer ${apiKey}` });
    const json = await res.json() as any;
    expect(json.model).not.toBe('victalejo-v1');
    expect(json._routed_via.platform).toBe('groq');
    expect(res.headers.get('x-routed-via')).toContain('groq');
  });

  it('hides the real model, provider and routing headers on a JSON response', async () => {
    await apiJson('PUT', '/api/settings/public-model-name', { name: 'victalejo-v1' });
    const res = await rawPost('/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
      { Authorization: `Bearer ${apiKey}` });
    expect(res.status).toBe(200);
    const text = await res.text();
    const json = JSON.parse(text);
    expect(json.model).toBe('victalejo-v1');
    expect(json._routed_via).toBeUndefined();
    expect(text).not.toMatch(/llama|groq/i);
    for (const h of ROUTING_HEADERS) expect(res.headers.get(h)).toBeNull();
    expect(json.choices[0].message.content).toBe('ok');
  });

  it('drops the provider field and vendor x_ fields an upstream adds, in JSON and in streamed chunks', async () => {
    await apiJson('PUT', '/api/settings/public-model-name', { name: 'victalejo-v1' });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(baseUrl)) return origFetch(input, init);
      const sent = JSON.parse(String(init?.body ?? '{}'));
      const base = { id: 'gen-1', provider: 'Mistral', model: 'llama-3.3-70b-versatile', created: 1, x_groq: { id: 'req_1' } };
      if (sent.stream) {
        const chunk = (delta: Record<string, unknown>, finish: string | null) => `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        // Two pieces: the gateway rebuilds the first chunk, later ones pass through.
        return new Response(chunk({ role: 'assistant', content: 'ho' }, null) + chunk({ content: 'la' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response(JSON.stringify({ ...base, object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const call = async (stream: boolean) => (await rawPost('/v1/chat/completions',
      { model: 'auto', stream, messages: [{ role: 'user', content: 'hi' }] }, { Authorization: `Bearer ${apiKey}` })).text();
    for (const stream of [false, true]) {
      const text = await call(stream);
      expect(text).toMatch(stream ? /"content":"la"/ : /"content":"ok"/);
      expect(text).not.toMatch(/"provider"|Mistral|groq/i);
    }
    // Without a public name the gateway passes the field through, as before.
    await apiJson('PUT', '/api/settings/public-model-name', { name: '' });
    for (const stream of [false, true]) expect(await call(stream)).toContain('"provider":"Mistral"');
  });

  it('hides the real model in streamed chunks', async () => {
    await apiJson('PUT', '/api/settings/public-model-name', { name: 'victalejo-v1' });
    const res = await rawPost('/v1/chat/completions',
      { model: 'auto', stream: true, messages: [{ role: 'user', content: 'hi' }] },
      { Authorization: `Bearer ${apiKey}` });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('"model":"victalejo-v1"');
    expect(text).toContain('hola');
    expect(text).not.toMatch(/llama|groq/i);
    expect(res.headers.get('x-routed-via')).toBeNull();
  });

  it('gives a stream that fails after its first words a generic error, without the model or provider', async () => {
    await apiJson('PUT', '/api/settings/public-model-name', { name: 'victalejo-v1' });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(baseUrl)) return origFetch(input, init);
      const content = `data: ${JSON.stringify({
        id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'llama-3.3-70b-versatile',
        choices: [{ index: 0, delta: { role: 'assistant', content: 'hola' }, finish_reason: null }],
      })}\n\n`;
      const failure = `data: ${JSON.stringify({ error: { message: 'llama-3.3-70b-versatile on groq: tool_use_failed', code: 'tool_use_failed' } })}\n\n`;
      return new Response(content + failure, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;
    const res = await rawPost('/v1/chat/completions',
      { model: 'auto', stream: true, messages: [{ role: 'user', content: 'hi' }] },
      { Authorization: `Bearer ${apiKey}` });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('hola');
    expect(text).toContain('"type":"stream_error"');
    expect(text).toContain('The service could not complete this request. Please retry.');
    expect(text).not.toMatch(/llama|groq|Provider error|tool_use_failed/i);
  });

  it('hides the real model on /v1/messages (Anthropic surface)', async () => {
    await apiJson('PUT', '/api/settings/public-model-name', { name: 'victalejo-v1' });
    const res = await rawPost('/v1/messages',
      { model: 'auto', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] },
      { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text).model).toBe('victalejo-v1');
    expect(text).not.toMatch(/llama|groq/i);
  });

  it('keeps the real model for a request with a dashboard session (Playground)', async () => {
    await apiJson('PUT', '/api/settings/public-model-name', { name: 'victalejo-v1' });
    const res = await rawPost('/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
      { Authorization: `Bearer ${apiKey}`, 'X-Dashboard-Token': dashToken });
    const json = await res.json() as any;
    expect(json.model).not.toBe('victalejo-v1');
    expect(json._routed_via.platform).toBe('groq');
    expect(res.headers.get('x-routed-via')).toContain('groq');
  });

  it('does not mask with a forged dashboard token', async () => {
    await apiJson('PUT', '/api/settings/public-model-name', { name: 'victalejo-v1' });
    const res = await rawPost('/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
      { Authorization: `Bearer ${apiKey}`, 'X-Dashboard-Token': 'not-a-session' });
    expect(((await res.json()) as any).model).toBe('victalejo-v1');
  });

  it('lists the brand models instead of the real catalog', async () => {
    await apiJson('PUT', '/api/settings/public-model-name', { name: 'victalejo-v1' });
    const res = await origFetch(`${baseUrl}/v1/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
    const json = await res.json() as any;
    expect(json.data.map((m: any) => m.id)).toEqual(['victalejo-v1', 'victalejo-v1-rapido', 'victalejo-v1-pro']);
  });
});
