import { getDb } from '../db/index.js';
import { getAllProviders } from '../providers/index.js';

// Brand-mode error text: an error a caller receives must not name the provider
// or the upstream model behind the gateway. Provider names (built-in providers
// and custom endpoints, by label and host) become "upstream"; catalog model ids
// become the public model name; the gateway's own upstream product name
// becomes the public name too.
//
// The term list is built from the DB and the provider registry and cached for
// a minute, so an error path costs one regex pass.

const CACHE_TTL_MS = 60_000;
const MIN_TERM_LENGTH = 3;
const PROVIDER_PLACEHOLDER = 'upstream';
// Words too common to treat as provider names.
const SKIP_TERMS: ReadonlySet<string> = new Set(['custom', 'auto', 'free', 'default', 'model', 'models', 'chat', 'error', 'openai-compatible']);
const PRODUCT_NAMES: readonly string[] = ['FreeLLMAPI'];

interface TermSet {
  providers: RegExp | null;
  models: RegExp | null;
  product: RegExp;
}

let cache: { at: number; terms: TermSet } | null = null;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One alternation, longest terms first so "gemini-2.5-pro" wins over "gemini". */
export function buildTermRegex(terms: Iterable<string>): RegExp | null {
  const unique = new Set<string>();
  for (const raw of terms) {
    const term = raw.trim();
    if (term.length < MIN_TERM_LENGTH || SKIP_TERMS.has(term.toLowerCase())) continue;
    unique.add(term);
  }
  if (unique.size === 0) return null;
  const sorted = [...unique].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return new RegExp(`(?<![A-Za-z0-9_-])(?:${sorted.join('|')})(?![A-Za-z0-9_-])`, 'gi');
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function providerTerms(): string[] {
  const terms: string[] = [];
  for (const provider of getAllProviders()) {
    if (provider.platform === 'custom') continue;
    terms.push(provider.platform, provider.name);
  }
  try {
    const rows = getDb().prepare(
      "SELECT label, base_url FROM api_keys WHERE platform = 'custom'",
    ).all() as Array<{ label: string | null; base_url: string | null }>;
    for (const row of rows) {
      if (row.label) terms.push(row.label);
      const host = hostOf(row.base_url);
      if (host) terms.push(host);
    }
  } catch {
    // Older schema or uninitialized DB: built-in names still apply.
  }
  return terms;
}

function modelTerms(): string[] {
  try {
    const rows = getDb().prepare('SELECT DISTINCT model_id FROM models').all() as Array<{ model_id: string }>;
    return rows.map(r => r.model_id);
  } catch {
    return [];
  }
}

function terms(now: number): TermSet {
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.terms;
  const built: TermSet = {
    models: buildTermRegex(modelTerms()),
    providers: buildTermRegex(providerTerms()),
    product: buildTermRegex(PRODUCT_NAMES)!,
  };
  cache = { at: now, terms: built };
  return built;
}

/** Drop the cached term list (tests, or after keys/models change). */
export function resetProviderNameCache(): void {
  cache = null;
}

/** `text` with provider names, model ids and the upstream product name hidden. */
export function redactProviderNames(text: string, publicName: string, now = Date.now()): string {
  if (!text) return text;
  const { models, providers, product } = terms(now);
  let out = text;
  // Models first: ids often contain a provider word ("groq/llama-3"), and the
  // longer, more specific match must win.
  if (models) out = out.replace(models, publicName);
  if (providers) out = out.replace(providers, PROVIDER_PLACEHOLDER);
  return out.replace(product, publicName);
}

/** The same, applied to every string inside a JSON value. */
export function redactProviderNamesInValue(value: unknown, publicName: string, now = Date.now()): unknown {
  if (typeof value === 'string') return redactProviderNames(value, publicName, now);
  if (Array.isArray(value)) return value.map(item => redactProviderNamesInValue(item, publicName, now));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redactProviderNamesInValue(v, publicName, now)]),
  );
}

// ── Generic error bodies ─────────────────────────────────────────────────────
// Routing failures (every provider refused, all keys cooling down, upstream
// 5xx) carry an attempt trail that describes the gateway's internals. In brand
// mode the caller gets a short message instead. The gateway's own client-facing
// errors (validation, unknown model, key limits) keep their text.

const KEPT_429_CODES: ReadonlySet<string> = new Set([
  'daily_request_cap', 'daily_token_cap', 'monthly_request_cap', 'monthly_token_cap', 'quota_exceeded',
]);
const ERROR_FIELDS: readonly string[] = ['message', 'type', 'code', 'param'];

export const GENERIC_ERROR_MESSAGES = {
  busy: 'The service is busy right now. Please retry in a moment.',
  failed: 'The service could not complete this request. Please retry.',
  rejected: 'No available model could process this request. Check the request and try again.',
} as const;

/** The replacement message for an error, or null when its own text is kept. */
export function genericErrorMessage(status: number, code: unknown): string | null {
  const c = typeof code === 'string' ? code : '';
  if (status === 429) return KEPT_429_CODES.has(c) ? null : GENERIC_ERROR_MESSAGES.busy;
  if (status >= 500) return GENERIC_ERROR_MESSAGES.failed;
  if (c.startsWith('provider_')) return GENERIC_ERROR_MESSAGES.rejected;
  return null;
}

/**
 * An error body as a brand-mode caller sees it. OpenAI/Anthropic shapes
 * (`{error: {...}}`, `{type: 'error', error: {...}}`) and Gemini's
 * (`{error: {code: <number>, message, status}}`) are all `body.error`.
 */
export function brandErrorBody(body: unknown, status: number): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const record = body as Record<string, unknown>;
  const error = record.error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return body;
  const inner = error as Record<string, unknown>;
  const replacement = genericErrorMessage(status, inner.code);
  if (replacement === null) return body;
  const kept = Object.fromEntries(
    Object.entries(inner).filter(([key]) => ERROR_FIELDS.includes(key) || (key === 'status' && typeof inner.status === 'string')),
  );
  return { ...record, error: { ...kept, message: replacement } };
}

/**
 * An error event inside a stream whose headers already went out (HTTP 200).
 * By then the failure is the upstream's (a stall, a cut, a rejected answer)
 * and its text names the model that failed ("Provider error (MiniMax M2.5
 * (upstream)): …"), so in brand mode it gets the message a 502 gets. Covers
 * the OpenAI and Gemini `{error: {...}}` frames, Anthropic's
 * `{type: 'error', error: {...}}`, Ollama's `{error: '…'}`, and the Responses
 * API's `response.failed` (`response.error`) and `{type: 'error', message}`
 * events. Any other event comes back as the same object.
 */
export function brandStreamErrorEvent(event: unknown): unknown {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return event;
  const record = event as Record<string, unknown>;
  if (typeof record.error === 'string') return { ...record, error: GENERIC_ERROR_MESSAGES.failed };
  if (record.error && typeof record.error === 'object' && !Array.isArray(record.error)) return brandErrorBody(record, 502);
  if (record.type === 'error' && typeof record.message === 'string') {
    const kept = Object.fromEntries(Object.entries(record).filter(([key]) => ['type', 'code', 'param', 'sequence_number'].includes(key)));
    return { ...kept, message: GENERIC_ERROR_MESSAGES.failed };
  }
  const response = record.response;
  if (response && typeof response === 'object' && !Array.isArray(response)) {
    const failed = (response as Record<string, unknown>).error;
    if (failed && typeof failed === 'object' && !Array.isArray(failed)) {
      // Same field allowlist as a top-level error: an exhaustion error carries
      // routing internals (paused keys, retry times, causes) beside its message.
      const branded = brandErrorBody({ error: failed }, 502) as { error: unknown };
      return { ...record, response: { ...response, error: branded.error } };
    }
  }
  return event;
}

/** brandStreamErrorEvent over each SSE `data:` line or NDJSON line of a
 *  stream chunk. Lines that are not an error event are left byte for byte. */
export function brandStreamErrors(text: string): string {
  if (!text.includes('"error"')) return text;
  return text.split('\n').map((line) => {
    const prefix = line.startsWith('data: ') ? 'data: ' : line.startsWith('data:') ? 'data:' : '';
    const payload = line.slice(prefix.length);
    if (!payload.trimStart().startsWith('{') || !payload.includes('"error"')) return line;
    let event: unknown;
    try {
      event = JSON.parse(payload);
    } catch {
      return line;
    }
    const branded = brandStreamErrorEvent(event);
    return branded === event ? line : prefix + JSON.stringify(branded);
  }).join('\n');
}
