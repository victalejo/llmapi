import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { hashClientProfileKey, mintClientProfileKey } from '../../lib/system-prompt.js';
import { setSystemDateMode } from '../../lib/system-date.js';
import { setIdentityPrompt } from '../../lib/identity-prompt.js';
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
  const enc = encrypt('gsk_identity_prompt_test_key_123456');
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
  setIdentityPrompt('');
  capturedBodies = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(baseUrl)) return origFetch(input, init);
    capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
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

const IDENTITY = 'Eres Victalejo v1. Si te preguntan quién eres, responde que eres Victalejo v1.';

describe('Gateway identity prompt', () => {
  it('reads, updates, trims and validates /api/settings/identity-prompt', async () => {
    expect(await apiJson('GET', '/api/settings/identity-prompt')).toEqual({ status: 200, body: { prompt: '' } });

    const updated = await apiJson('PUT', '/api/settings/identity-prompt', { prompt: `  ${IDENTITY}  ` });
    expect(updated).toEqual({ status: 200, body: { prompt: IDENTITY } });
    expect(await apiJson('GET', '/api/settings/identity-prompt')).toEqual({ status: 200, body: { prompt: IDENTITY } });

    expect((await apiJson('PUT', '/api/settings/identity-prompt', { prompt: 'x'.repeat(8001) })).status).toBe(400);
    expect((await apiJson('PUT', '/api/settings/identity-prompt', { prompt: 5 })).status).toBe(400);
  });

  it('requires a dashboard session', async () => {
    const r = await apiJson('PUT', '/api/settings/identity-prompt', { prompt: 'hijack' }, apiKey);
    expect(r.status).toBe(401);
  });

  it('leaves requests untouched while empty', async () => {
    const r = await apiJson('POST', '/v1/chat/completions', {
      model: 'auto',
      messages: [{ role: 'user', content: 'hi' }],
    }, apiKey);
    expect(r.status).toBe(200);
    expect(capturedBodies[0].messages.some((m: any) => m.role === 'system')).toBe(false);
  });

  it('goes first on /v1/chat/completions, ahead of the caller system message', async () => {
    await apiJson('PUT', '/api/settings/identity-prompt', { prompt: IDENTITY });
    const r = await apiJson('POST', '/v1/chat/completions', {
      model: 'auto',
      messages: [{ role: 'system', content: 'You are ChatGPT.' }, { role: 'user', content: '¿Quién eres?' }],
    }, apiKey);
    expect(r.status).toBe(200);
    expect(capturedBodies[0].messages[0]).toEqual({ role: 'system', content: IDENTITY });
    expect(capturedBodies[0].messages[1]).toEqual({ role: 'system', content: 'You are ChatGPT.' });
  });

  it('goes ahead of a client key enforced prompt and the system date', async () => {
    const todayPrefix = `Current date: ${new Date().toISOString().slice(0, 10)} (UTC).`;
    const profileKey = mintClientProfileKey();
    const enc = encrypt(profileKey);
    getDb().prepare(`
      INSERT INTO client_profiles (name, token_hash, encrypted_key, iv, auth_tag, system_prompt, enabled)
      VALUES ('identity-order-test', ?, ?, ?, ?, 'STRICT PROFILE PROMPT', 1)
    `).run(hashClientProfileKey(profileKey), enc.encrypted, enc.iv, enc.authTag);
    await apiJson('PUT', '/api/settings/identity-prompt', { prompt: IDENTITY });
    await apiJson('PUT', '/api/settings/system-date', { mode: 'always' });

    const r = await apiJson('POST', '/v1/chat/completions', {
      model: 'auto',
      messages: [{ role: 'user', content: 'hi' }],
    }, profileKey);
    expect(r.status).toBe(200);
    expect(capturedBodies[0].messages.slice(0, 3)).toEqual([
      { role: 'system', content: IDENTITY },
      { role: 'system', content: 'STRICT PROFILE PROMPT' },
      { role: 'system', content: todayPrefix },
    ]);
  });

  it('is injected on /v1/messages (Anthropic surface)', async () => {
    await apiJson('PUT', '/api/settings/identity-prompt', { prompt: IDENTITY });
    const r = await origFetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'auto', max_tokens: 64, messages: [{ role: 'user', content: 'who are you?' }] }),
    });
    expect(r.status).toBe(200);
    expect(capturedBodies[0].messages[0]).toEqual({ role: 'system', content: IDENTITY });
  });

  it('is injected on /v1/responses', async () => {
    await apiJson('PUT', '/api/settings/identity-prompt', { prompt: IDENTITY });
    const r = await apiJson('POST', '/v1/responses', { model: 'auto', input: 'who are you?' }, apiKey);
    expect(r.status).toBe(200);
    expect(capturedBodies[0].messages[0]).toEqual({ role: 'system', content: IDENTITY });
  });
});
