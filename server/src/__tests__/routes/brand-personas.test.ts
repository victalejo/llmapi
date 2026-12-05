import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey, setSetting } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { setSystemDateMode } from '../../lib/system-date.js';
import { setPublicModelName } from '../../lib/model-mask.js';
import { BRAND_MODELS_SETTING, setBrandModels } from '../../lib/brand-models.js';
import { IDENTITY_PROMPT_SETTING } from '../../lib/identity-prompt.js';
import { mintDashboardToken } from '../helpers/auth.js';

// Personas: a brand model with a system prompt (victalejo-profe) sends that
// prompt to whichever upstream answers, on every chat surface.

let server: http.Server;
let baseUrl: string;
let unifiedKey: string;
let origFetch: typeof fetch;
let upstreamBodies: Array<{ messages?: Array<{ role: string; content: unknown }> }>;

beforeAll(() => {
  initDb(':memory:');
  server = createApp().listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  unifiedKey = getUnifiedApiKey();
  origFetch = globalThis.fetch;
  const enc = encrypt('gsk_brand_personas_test_key_12345');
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
  setSetting(IDENTITY_PROMPT_SETTING, 'Eres Victalejo v1.');
  setBrandModels([
    { id: 'victalejo-v1', target: 'auto', description: '' },
    { id: 'victalejo-profe', target: 'auto', description: 'Profesor', systemPrompt: 'Explicas como un profesor paciente.' },
  ]);
  upstreamBodies = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(baseUrl)) return origFetch(input, init);
    upstreamBodies.push(JSON.parse(String(init?.body ?? '{}')));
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
  setSetting(BRAND_MODELS_SETTING, '');
  setSetting(IDENTITY_PROMPT_SETTING, '');
});

async function chat(body: unknown) {
  const res = await origFetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${unifiedKey}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as { model?: string } };
}

function systemTexts(): string[] {
  const last = upstreamBodies[upstreamBodies.length - 1];
  return (last?.messages ?? []).filter(m => m.role === 'system').map(m => String(m.content));
}

describe('brand personas', () => {
  it('sends the persona prompt after the identity prompt', async () => {
    const res = await chat({ model: 'victalejo-profe', messages: [{ role: 'user', content: 'hola' }] });
    expect(res.status).toBe(200);
    expect(res.body.model).toBe('victalejo-profe');
    const systems = systemTexts();
    expect(systems[0]).toBe('Eres Victalejo v1.');
    expect(systems[1]).toBe('Explicas como un profesor paciente.');
  });

  it('adds nothing for a brand model without a persona', async () => {
    const res = await chat({ model: 'victalejo-v1', messages: [{ role: 'user', content: 'hola' }] });
    expect(res.status).toBe(200);
    expect(systemTexts().some(s => s.includes('profesor'))).toBe(false);
  });
});

describe('brand models settings', () => {
  it('saves and returns the persona prompt', async () => {
    const res = await origFetch(`${baseUrl}/api/settings/brand-models`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${mintDashboardToken()}` },
      body: JSON.stringify({ models: [{ id: 'victalejo-sarcastico', target: 'auto', description: '', systemPrompt: 'Respondes con sarcasmo.' }] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { models: Array<{ id: string; systemPrompt?: string }> };
    expect(body.models[0]).toMatchObject({ id: 'victalejo-sarcastico', systemPrompt: 'Respondes con sarcasmo.' });
  });
});
