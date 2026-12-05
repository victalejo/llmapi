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

// The client portal's request history (/portal/api/requests) and the portal
// page's client area.

let server: http.Server;
let baseUrl: string;
let unifiedKey: string;
let origFetch: typeof fetch;
let upstreamFails = false;

beforeAll(() => {
  initDb(':memory:');
  const app = createApp();
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  unifiedKey = getUnifiedApiKey();
  origFetch = globalThis.fetch;
  const enc = encrypt('gsk_portal_history_test_key_12345');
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
  getDb().prepare('DELETE FROM client_profiles').run();
  getDb().prepare('DELETE FROM requests').run();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(baseUrl)) return origFetch(input, init);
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

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await origFetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

function createClientKey(): string {
  const key = mintClientProfileKey();
  const { encrypted, iv, authTag } = encrypt(key);
  getDb().prepare(`
    INSERT INTO client_profiles (name, token_hash, encrypted_key, iv, auth_tag) VALUES ('cliente', ?, ?, ?, ?)
  `).run(hashClientProfileKey(key), encrypted, iv, authTag);
  return key;
}

const chat = (model?: string) => ({ ...(model ? { model } : {}), messages: [{ role: 'user', content: 'hola' }] });

describe('portal page', () => {
  it('has the client area and fills code samples in the browser', async () => {
    const html = await (await origFetch(`${baseUrl}/portal`)).text();
    for (const view of ['resumen', 'peticiones', 'playground', 'integracion']) {
      expect(html).toContain(`data-view-panel="${view}"`);
    }
    expect(html).toContain('data-template="curl {ORIGIN}/v1/chat/completions');
    expect(html).toContain('data-default-model="victalejo-v1"');
    expect(html).not.toMatch(/<script>/);
    expect(html).toContain('href="/chat"');
  });

  it('loads the script by content hash so a deploy never runs a stale cached copy', async () => {
    const html = await (await origFetch(`${baseUrl}/portal`)).text();
    const src = /<script src="(\/portal\/portal\.js\?v=[0-9a-f]{12})"><\/script>/.exec(html)?.[1];
    expect(src).toBeDefined();
    const pinned = await origFetch(`${baseUrl}${src}`);
    expect(pinned.headers.get('cache-control')).toContain('immutable');
    const bare = await origFetch(`${baseUrl}/portal/portal.js`);
    expect(bare.headers.get('cache-control')).toBe('no-cache');
    const stale = await origFetch(`${baseUrl}/portal/portal.js?v=000000000000`);
    expect(stale.headers.get('cache-control')).toBe('no-cache');
  });

  it('serves a script that parses', async () => {
    const res = await origFetch(`${baseUrl}/portal/portal.js`);
    expect(res.headers.get('content-type')).toMatch(/javascript/);
    const js = await res.text();
    expect(() => new Function(js)).not.toThrow();
  });
});

describe('request history', () => {
  it('lists the key\'s own requests with the model it asked for', async () => {
    const key = createClientKey();
    const other = createClientKey();
    expect((await call('POST', '/v1/chat/completions', key, chat('victalejo-v1-rapido'))).status).toBe(200);
    expect((await call('POST', '/v1/chat/completions', key, chat())).status).toBe(200);
    expect((await call('POST', '/v1/chat/completions', other, chat('victalejo-v1-pro'))).status).toBe(200);

    const res = await call('GET', '/portal/api/requests', key);
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e: any) => e.model)).toEqual(['victalejo-v1', 'victalejo-v1-rapido']);
    expect(res.body.entries[0]).toMatchObject({ status: 'success', type: 'chat', inputTokens: 12, outputTokens: 2, message: null });
    expect(res.body.nextBefore).toBeNull();
    expect(res.text).not.toMatch(/groq|llama|platform|client_ip/i);
  });

  it('pages newest first with a cursor', async () => {
    const key = createClientKey();
    for (let i = 0; i < 3; i++) await call('POST', '/v1/chat/completions', key, chat('victalejo-v1'));
    const first = await call('GET', '/portal/api/requests?limit=2', key);
    expect(first.body.entries).toHaveLength(2);
    expect(first.body.nextBefore).toBe(first.body.entries[1].id);
    const second = await call('GET', `/portal/api/requests?limit=2&before=${first.body.nextBefore}`, key);
    expect(second.body.entries).toHaveLength(1);
    expect(second.body.entries[0].id).toBeLessThan(first.body.entries[1].id);
    expect(second.body.nextBefore).toBeNull();
  });

  it('serves the unified key its own history and refuses unknown keys', async () => {
    await call('POST', '/v1/chat/completions', unifiedKey, chat('victalejo-v1-pro'));
    const res = await call('GET', '/portal/api/requests', unifiedKey);
    expect(res.status).toBe(200);
    expect(res.body.entries[0].model).toBe('victalejo-v1-pro');
    expect((await call('GET', '/portal/api/requests', 'vic_not_a_real_key')).status).toBe(401);
  });

  // Last: the failing upstream pauses the test key for the rest of the file.
  it('shows a failed request without the upstream error text', async () => {
    const key = createClientKey();
    upstreamFails = true;
    await call('POST', '/v1/chat/completions', key, chat('victalejo-v1'));
    const res = await call('GET', '/portal/api/requests', key);
    expect(res.body.entries.length).toBeGreaterThan(0);
    const failed = res.body.entries[0];
    expect(failed.status).toBe('error');
    expect(typeof failed.message).toBe('string');
    expect(res.text).not.toMatch(/groq|llama|overloaded/i);
  });
});
