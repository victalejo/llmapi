import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey, setSetting } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { hashClientProfileKey, mintClientProfileKey } from '../../lib/system-prompt.js';
import { setSystemDateMode } from '../../lib/system-date.js';
import { setPublicModelName } from '../../lib/model-mask.js';
import { BRAND_MODELS_SETTING } from '../../lib/brand-models.js';
import { resetProviderNameCache } from '../../lib/provider-name-redaction.js';
import { mintDashboardToken } from '../helpers/auth.js';
import { mintUrlToken } from '../../services/url-tokens.js';
import { inFlightCount } from '../../lib/gateway-policy.js';

let server: http.Server;
let baseUrl: string;
let dashToken: string;
let unifiedKey: string;
let origFetch: typeof fetch;
let capturedBodies: Array<Record<string, any>>;
let upstreamFails = false;

beforeAll(async () => {
  initDb(':memory:');
  const app = createApp();
  server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
  dashToken = mintDashboardToken();
  unifiedKey = getUnifiedApiKey();
  origFetch = globalThis.fetch;

  const enc = encrypt('gsk_gateway_policy_test_key_12345');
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
  setSetting(BRAND_MODELS_SETTING, '');
  resetProviderNameCache();
  upstreamFails = false;
  capturedBodies = [];
  getDb().prepare('DELETE FROM client_profiles').run();
  getDb().prepare('DELETE FROM api_key_usage_hourly').run();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(baseUrl)) return origFetch(input, init);
    capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
    if (upstreamFails) {
      return new Response(JSON.stringify({ error: { message: 'Groq: model llama-3.3-70b-versatile is overloaded' } }), {
        status: 400, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({
      id: 'chatcmpl-test', object: 'chat.completion', created: 1, model: 'llama-3.3-70b-versatile',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = origFetch;
  setPublicModelName('');
});

async function call(method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await origFetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, headers: res.headers, body: json, text };
}

function createClientKey(limits: Record<string, unknown> = {}): string {
  const key = mintClientProfileKey();
  const { encrypted, iv, authTag } = encrypt(key);
  const info = getDb().prepare(`
    INSERT INTO client_profiles (name, token_hash, encrypted_key, iv, auth_tag) VALUES ('cliente', ?, ?, ?, ?)
  `).run(hashClientProfileKey(key), encrypted, iv, authTag);
  const id = Number(info.lastInsertRowid);
  for (const [column, value] of Object.entries(limits)) {
    getDb().prepare(`UPDATE client_profiles SET ${column} = ? WHERE id = ?`).run(value as never, id);
  }
  return key;
}

function clientIdOf(key: string): number {
  return (getDb().prepare('SELECT id FROM client_profiles WHERE token_hash = ?').get(hashClientProfileKey(key)) as { id: number }).id;
}

function recordUsage(id: number, requests: number, tokens: number): void {
  const hour = new Date().toISOString().slice(0, 13).replace('T', ' ') + ':00:00';
  getDb().prepare(`
    INSERT INTO api_key_usage_hourly (hour, client_api_key_id, total_requests, success_count, error_count, input_tokens, output_tokens)
    VALUES (?, ?, ?, ?, 0, ?, 0)
  `).run(hour, id, requests, requests, tokens);
}

const chat = (model?: string) => ({ ...(model ? { model } : {}), messages: [{ role: 'user', content: 'hola' }] });

describe('brand models', () => {
  it('routes a brand model to its target and names it in the response', async () => {
    const res = await call('POST', '/v1/chat/completions', unifiedKey, chat('victalejo-v1-rapido'));
    expect(res.status).toBe(200);
    expect(res.body.model).toBe('victalejo-v1-rapido');
    expect(capturedBodies[0].model).not.toMatch(/victalejo/);
  });

  it('lists only brand models on /v1/models, shaped like the auto entry', async () => {
    const res = await call('GET', '/v1/models', unifiedKey);
    expect(res.status).toBe(200);
    const ids = res.body.data.map((m: any) => m.id);
    expect(ids).toEqual(['victalejo-v1', 'victalejo-v1-rapido', 'victalejo-v1-pro']);
    expect(res.body.data[0].owned_by).toBe('victalejo');
    expect(res.text).not.toMatch(/llama|groq|freellmapi/i);
  });

  it('lists brand models in the Anthropic, Gemini and Ollama listings', async () => {
    const anthropic = await call('GET', '/v1/models', unifiedKey, undefined, { 'anthropic-version': '2023-06-01' });
    expect(anthropic.body.data.map((m: any) => m.id)).toContain('victalejo-v1-pro');
    expect(anthropic.body.last_id).toBe('victalejo-v1-pro');
    const gemini = await call('GET', '/v1beta/models', unifiedKey);
    expect(gemini.body.models.map((m: any) => m.name)).toEqual([
      'models/victalejo-v1', 'models/victalejo-v1-rapido', 'models/victalejo-v1-pro',
    ]);
    setSetting('ollama_emulation', 'key-required');
    const ollama = await call('GET', '/api/tags', unifiedKey);
    setSetting('ollama_emulation', 'off');
    expect(ollama.body.models.map((m: any) => m.name)).toEqual(['victalejo-v1', 'victalejo-v1-rapido', 'victalejo-v1-pro']);
  });

  it('retrieves a brand model and 404s anything else', async () => {
    const found = await call('GET', '/v1/models/victalejo-v1-pro', unifiedKey);
    expect(found.status).toBe(200);
    expect(found.body.id).toBe('victalejo-v1-pro');
    const missing = await call('GET', '/v1/models/llama-3.3-70b-versatile', unifiedKey);
    expect(missing.status).toBe(404);
  });

  it('keeps the real catalog for the dashboard', async () => {
    const res = await call('GET', '/v1/models', unifiedKey, undefined, { 'X-Dashboard-Token': dashToken });
    expect(res.body.data.map((m: any) => m.id)).toContain('auto');
  });

  it('uses a saved list instead of the defaults', async () => {
    setSetting(BRAND_MODELS_SETTING, JSON.stringify([{ id: 'vic-codigo', target: 'auto:smart', description: 'Code' }]));
    const res = await call('GET', '/v1/models', unifiedKey);
    expect(res.body.data.map((m: any) => m.id)).toEqual(['vic-codigo']);
    const chatRes = await call('POST', '/v1/chat/completions', unifiedKey, chat('vic-codigo'));
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.model).toBe('vic-codigo');
  });

  it('is off without a public model name', async () => {
    setPublicModelName('');
    const res = await call('GET', '/v1/models', unifiedKey);
    expect(res.body.data.map((m: any) => m.id)).toContain('auto');
  });
});

describe('client key limits', () => {
  it('refuses an expired key', async () => {
    const key = createClientKey({ expires_at: '2020-01-01T00:00:00.000Z' });
    const res = await call('POST', '/v1/chat/completions', key, chat('victalejo-v1'));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('key_expired');
  });

  it('refuses a key over its daily request cap with Retry-After', async () => {
    const key = createClientKey({ daily_request_cap: 2 });
    recordUsage(clientIdOf(key), 2, 10);
    const res = await call('POST', '/v1/chat/completions', key, chat('victalejo-v1'));
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('daily_request_cap');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('refuses a key over its monthly token cap', async () => {
    const key = createClientKey({ monthly_token_cap: 100 });
    recordUsage(clientIdOf(key), 1, 150);
    const res = await call('POST', '/v1/chat/completions', key, chat('victalejo-v1'));
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('monthly_token_cap');
  });

  it('lets a key under its caps through', async () => {
    const key = createClientKey({ daily_request_cap: 5, monthly_token_cap: 1000 });
    recordUsage(clientIdOf(key), 1, 10);
    const res = await call('POST', '/v1/chat/completions', key, chat('victalejo-v1'));
    expect(res.status).toBe(200);
  });

  it('does not spend caps on listing models', async () => {
    const key = createClientKey({ daily_request_cap: 1 });
    recordUsage(clientIdOf(key), 1, 10);
    const res = await call('GET', '/v1/models', key);
    expect(res.status).toBe(200);
  });

  it('restricts a key to its allowed models', async () => {
    const key = createClientKey({ allowed_models: JSON.stringify(['victalejo-v1-rapido']) });
    const denied = await call('POST', '/v1/chat/completions', key, chat('victalejo-v1-pro'));
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('model_not_allowed');
    const allowed = await call('POST', '/v1/chat/completions', key, chat('victalejo-v1-rapido'));
    expect(allowed.status).toBe(200);
    const omitted = await call('POST', '/v1/chat/completions', key, chat());
    expect(omitted.status).toBe(200);
    expect(omitted.body.model).toBe('victalejo-v1-rapido');
    const listed = await call('GET', '/v1/models', key);
    expect(listed.body.data.map((m: any) => m.id)).toEqual(['victalejo-v1-rapido']);
  });

  it('never limits the unified key', async () => {
    recordUsage(0, 10_000, 10_000_000);
    const res = await call('POST', '/v1/chat/completions', unifiedKey, chat('victalejo-v1'));
    expect(res.status).toBe(200);
  });
});

describe('review hardening', () => {
  it('refuses multipart uploads from a model-restricted key', async () => {
    const key = createClientKey({ allowed_models: JSON.stringify(['victalejo-v1-rapido']) });
    const form = new FormData();
    form.append('model', 'whisper-large-v3');
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }), 'a.wav');
    const res = await origFetch(`${baseUrl}/v1/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error.code).toBe('model_not_allowed');
  });

  it('lists brand models through a URL token', async () => {
    const { token } = mintUrlToken('test');
    const res = await origFetch(`${baseUrl}/v1/t/${token}/models`);
    expect(res.status).toBe(200);
    const json = await res.json() as any;
    expect(json.data.map((m: any) => m.id)).toEqual(['victalejo-v1', 'victalejo-v1-rapido', 'victalejo-v1-pro']);
  });

  it('does not crash on a malformed escape in a Gemini path', async () => {
    const res = await call('POST', '/v1beta/models/%E0%A4:generateContent', unifiedKey, { contents: [{ parts: [{ text: 'hola' }] }] });
    expect(res.status).toBeLessThan(500);
  });

  it('authorizes the same key it limits when several are sent', async () => {
    const key = createClientKey({ daily_request_cap: 1 });
    recordUsage(clientIdOf(key), 1, 10);
    const res = await call('POST', '/v1/chat/completions', 'not-a-real-key', chat('victalejo-v1'), { 'x-api-key': key });
    expect(res.status).toBe(401);
  });

  it('applies to case and trailing-slash variants of a path', async () => {
    const key = createClientKey({ daily_request_cap: 1 });
    recordUsage(clientIdOf(key), 1, 10);
    const upper = await call('POST', '/V1/Chat/Completions', key, chat('victalejo-v1'));
    expect(upper.status).toBe(429);
    const slash = await call('POST', '/v1/chat/completions/', key, chat('victalejo-v1'));
    expect(slash.status).toBe(429);
    const listed = await call('GET', '/V1/Models/', unifiedKey);
    expect(listed.body.data.map((m: any) => m.id)).toEqual(['victalejo-v1', 'victalejo-v1-rapido', 'victalejo-v1-pro']);
  });

  it('treats a multipart body as unreadable whatever its parameters say', async () => {
    const key = createClientKey({ allowed_models: JSON.stringify(['victalejo-v1-rapido']) });
    const res = await origFetch(`${baseUrl}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'multipart/form-data; boundary=x; x=json' },
      body: '--x--',
    });
    expect(res.status).toBe(403);
  });

  it('counts requests still in flight against a request cap', async () => {
    const key = createClientKey({ daily_request_cap: 1 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const mocked = globalThis.fetch as ReturnType<typeof vi.fn>;
    const original = mocked.getMockImplementation()!;
    mocked.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).startsWith(baseUrl)) await gate;
      return original(input, init);
    });
    const first = call('POST', '/v1/chat/completions', key, chat('victalejo-v1'));
    for (let i = 0; i < 50 && inFlightCount(clientIdOf(key)) === 0; i++) await new Promise(r => setTimeout(r, 10));
    expect(inFlightCount(clientIdOf(key))).toBe(1);
    const second = await call('POST', '/v1/chat/completions', key, chat('victalejo-v1'));
    expect(second.status).toBe(429);
    release();
    expect((await first).status).toBe(200);
    expect(inFlightCount(clientIdOf(key))).toBe(0);
  });
});

describe('client key limits API', () => {
  it('saves and returns limits with usage', async () => {
    const created = await call('POST', '/api/client-profiles', dashToken, {
      name: 'Acme', dailyRequestCap: 100, monthlyTokenCap: 50000, expiresAt: '2030-01-01T00:00:00Z', allowedModels: ['victalejo-v1'],
    });
    expect(created.status).toBe(201);
    expect(created.body.limits).toMatchObject({ dailyRequestCap: 100, monthlyTokenCap: 50000, allowedModels: ['victalejo-v1'] });
    expect(created.body.limits.expiresAt).toBe('2030-01-01T00:00:00.000Z');
    expect(created.body.usage.today.requests).toBe(0);

    const updated = await call('PATCH', `/api/client-profiles/${created.body.id}`, dashToken, { dailyRequestCap: 0, expiresAt: null, allowedModels: [] });
    expect(updated.body.limits).toMatchObject({ dailyRequestCap: 0, monthlyTokenCap: 50000, expiresAt: null, allowedModels: [] });
  });

  it('rejects negative caps', async () => {
    const res = await call('POST', '/api/client-profiles', dashToken, { name: 'Bad', dailyRequestCap: -1 });
    expect(res.status).toBe(400);
  });
});

describe('brand models settings API', () => {
  it('returns defaults, saves a list and resets', async () => {
    const initial = await call('GET', '/api/settings/brand-models', dashToken);
    expect(initial.body.custom).toBe(false);
    expect(initial.body.models).toHaveLength(3);

    const saved = await call('PUT', '/api/settings/brand-models', dashToken, { models: [{ id: 'vic-mini', target: 'auto:fast' }] });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ custom: true, models: [{ id: 'vic-mini', target: 'auto:fast', description: '' }] });

    const dup = await call('PUT', '/api/settings/brand-models', dashToken, { models: [{ id: 'a1', target: 'auto' }, { id: 'A1', target: 'auto' }] });
    expect(dup.status).toBe(400);
    const reserved = await call('PUT', '/api/settings/brand-models', dashToken, { models: [{ id: 'auto', target: 'auto' }] });
    expect(reserved.status).toBe(400);

    const reset = await call('DELETE', '/api/settings/brand-models', dashToken);
    expect(reset.body.custom).toBe(false);
  });
});

describe('/v1/completions default output budget', () => {
  it('gives a plain prompt room for an answer and keeps autocomplete short', async () => {
    await call('POST', '/v1/completions', unifiedKey, { model: 'victalejo-v1', prompt: 'Hola' });
    expect(capturedBodies.at(-1)!.max_tokens ?? capturedBodies.at(-1)!.max_completion_tokens).toBe(4096);
    await call('POST', '/v1/completions', unifiedKey, { model: 'victalejo-v1', prompt: 'def f(', suffix: ')' });
    expect(capturedBodies.at(-1)!.max_tokens ?? capturedBodies.at(-1)!.max_completion_tokens).toBe(128);
  });
});

describe('portal', () => {
  it('serves the landing page with the brand models', async () => {
    const res = await origFetch(`${baseUrl}/portal`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Victalejo</title>');
    expect(html).toContain('victalejo-v1-rapido');
    expect(html).not.toContain('<script>');
  });

  it('escapes operator text', async () => {
    await call('PUT', '/api/settings/portal', dashToken, { title: '<b>X</b>', plans: 'Plan A\n\nPlan <i>B</i>' });
    const html = await (await origFetch(`${baseUrl}/portal`)).text();
    expect(html).toContain('&lt;b&gt;X&lt;/b&gt;');
    expect(html).toContain('<p>Plan &lt;i&gt;B&lt;/i&gt;</p>');
    await call('PUT', '/api/settings/portal', dashToken, { title: '', plans: '' });
  });

  it('describes the caller key and refuses bad keys', async () => {
    const key = createClientKey({ daily_request_cap: 10, allowed_models: JSON.stringify(['victalejo-v1-pro']) });
    recordUsage(clientIdOf(key), 3, 300);
    const me = await call('GET', '/portal/api/me', key);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ kind: 'client', name: 'cliente', canRotate: true });
    expect(me.body.usage.today).toEqual({ requests: 3, tokens: 300 });
    expect(me.body.series).toHaveLength(30);
    expect(me.body.models.map((m: any) => m.id)).toEqual(['victalejo-v1-pro']);
    expect(me.text).not.toContain(key);

    const bad = await call('GET', '/portal/api/me', 'vic_not_a_real_key');
    expect(bad.status).toBe(401);
    const dash = await call('GET', '/portal/api/me', dashToken);
    expect(dash.status).toBe(401);
  });

  it('rotates a client key: the new key works, the old one stops', async () => {
    const key = createClientKey();
    const rotated = await call('POST', '/portal/api/rotate', key);
    expect(rotated.status).toBe(200);
    expect(rotated.body.key).toMatch(/^vic_/);
    expect((await call('GET', '/portal/api/me', key)).status).toBe(401);
    expect((await call('GET', '/portal/api/me', rotated.body.key)).status).toBe(200);
  });

  it('does not rotate the unified key', async () => {
    const res = await call('POST', '/portal/api/rotate', unifiedKey);
    expect(res.status).toBe(403);
  });
});

// Last: the failing upstream pauses the test key for the rest of the file.
describe('error redaction', () => {
  it('hides provider and model names in error responses', async () => {
    upstreamFails = true;
    const res = await call('POST', '/v1/chat/completions', unifiedKey, chat('victalejo-v1'));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.error.message).toBe('No available model could process this request. Check the request and try again.');
    expect(res.text).not.toMatch(/groq|llama-3\.3/i);
  });
});
