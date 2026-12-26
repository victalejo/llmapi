import type { NextFunction, Request, Response } from 'express';
import { getSetting, setSetting } from '../db/index.js';
import { validateSession } from '../services/auth.js';
import { brandErrorBody, brandStreamErrors, redactProviderNames, redactProviderNamesInValue } from './provider-name-redaction.js';

// Public model name. When set, inference responses stop revealing which
// upstream model and provider answered: every `model` / `modelVersion` field
// (JSON bodies and streamed SSE / NDJSON chunks alike) reads as this name, the
// `_routed_via` body field is dropped, and the routing headers that name the
// provider or model (X-Routed-Via, X-Provider, X-Model, fallback trail...) are
// not sent. Top-level fields that name who answered are dropped too:
// `provider` (OpenRouter-style upstreams add one, and the gateway's own
// embeddings, rerank, search and image responses carry one), `_provider`
// (moderations), `_fusion` (each fusion panel member's platform) and any
// `x_*` extension (a vendor's, like x_groq, or the gateway's x_fusion).
// Fusion's Responses surface lists its route in `metadata` (fusion_panel,
// fusion_judge: "platform/model"); those two entries are dropped as well.
//
// The real route is still recorded in the request log and analytics. A request
// that also carries a valid dashboard session (X-Dashboard-Token, as the
// Playground sends it) sees the real model, so the operator keeps visibility.
//
// Error bodies additionally lose provider names and real model ids
// (lib/provider-name-redaction.ts). A route that resolved a brand model
// (lib/brand-models.ts) sets res.locals.publicModelName so the response names
// the brand model the caller asked for.
//
// Precedence: dashboard setting > FREELLMAPI_PUBLIC_MODEL_NAME env var > off.

export const PUBLIC_MODEL_NAME_SETTING = 'public_model_name';
export const PUBLIC_MODEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/ -]{0,79}$/;

export const MASKED_HEADERS: ReadonlySet<string> = new Set([
  'x-routed-via',
  'x-provider',
  'x-model',
  'x-fallback-trail',
  'x-fallback-detail',
  'x-fallback-attempts',
  'x-block-cause-detail',
]);

const MODEL_KEYS: ReadonlySet<string> = new Set(['model', 'modelVersion', 'model_version']);
const HIDDEN_KEYS: ReadonlySet<string> = new Set(['_routed_via']);
// Only at the top of a response or stream event: deeper down, a key by that
// name can be ordinary data. OpenAI's schema defines no `x_*` field.
const TOP_LEVEL_HIDDEN_KEYS: ReadonlySet<string> = new Set(['provider', '_provider', '_fusion']);
const isTopLevelHidden = (key: string): boolean => TOP_LEVEL_HIDDEN_KEYS.has(key) || key.startsWith('x_');
// Entries of a `metadata` object, at any depth (a Responses body or the
// `response` of a stream event).
const METADATA_HIDDEN_KEYS: ReadonlySet<string> = new Set(['fusion_panel', 'fusion_judge']);
const HIDDEN_FIELD_HINT = /"(?:provider|_provider|_fusion|x_[^"]*|fusion_panel|fusion_judge)"\s*:/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function getPublicModelName(): string {
  try {
    const stored = getSetting(PUBLIC_MODEL_NAME_SETTING);
    if (stored !== undefined) return stored.trim();
  } catch {
    // DB may not be initialized yet in isolated unit tests; fall through to env.
  }
  return (process.env.FREELLMAPI_PUBLIC_MODEL_NAME ?? '').trim();
}

export function setPublicModelName(name: string): string {
  const value = name.trim();
  setSetting(PUBLIC_MODEL_NAME_SETTING, value);
  return value;
}

/** A copy of `value` with every model field renamed and routing fields removed. */
export function maskModelInValue(value: unknown, publicName: string, topLevel = true): unknown {
  if (Array.isArray(value)) return value.map(item => maskModelInValue(item, publicName, topLevel));
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (HIDDEN_KEYS.has(key) || (topLevel && isTopLevelHidden(key))) continue;
    if (key === 'metadata' && isPlainObject(inner)) {
      const kept = Object.fromEntries(Object.entries(inner).filter(([entry]) => !METADATA_HIDDEN_KEYS.has(entry)));
      out[key] = maskModelInValue(kept, publicName, false);
      continue;
    }
    out[key] = MODEL_KEYS.has(key) && typeof inner === 'string'
      ? publicName
      : maskModelInValue(inner, publicName, false);
  }
  return out;
}

function hasHiddenMetadata(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasHiddenMetadata);
  if (!isPlainObject(value)) return false;
  return Object.entries(value).some(([key, inner]) =>
    (key === 'metadata' && isPlainObject(inner) && Object.keys(inner).some(entry => METADATA_HIDDEN_KEYS.has(entry)))
    || hasHiddenMetadata(inner));
}

/** Each JSON line of `text` (a body, an SSE `data:` line or an NDJSON line)
 *  that carries a hidden field, masked as a value. Other lines stay byte for byte. */
function maskHiddenFieldLines(text: string, publicName: string): string {
  if (!HIDDEN_FIELD_HINT.test(text)) return text;
  return text.split('\n').map((line) => {
    const prefix = line.startsWith('data: ') ? 'data: ' : line.startsWith('data:') ? 'data:' : '';
    const payload = line.slice(prefix.length);
    if (!payload.trimStart().startsWith('{') || !HIDDEN_FIELD_HINT.test(payload)) return line;
    let event: unknown;
    try {
      event = JSON.parse(payload);
    } catch {
      return line;
    }
    if (!isPlainObject(event)) return line;
    if (!Object.keys(event).some(isTopLevelHidden) && !hasHiddenMetadata(event)) return line;
    return prefix + JSON.stringify(maskModelInValue(event, publicName));
  }).join('\n');
}

const MODEL_FIELD_RE = /"(model|modelVersion|model_version)"(\s*):(\s*)"(?:[^"\\]|\\.)*"/g;
// `_routed_via` is a flat object ({ platform, model }); remove it with the comma
// that joins it to its neighbour so the JSON stays valid.
const ROUTED_VIA_RE = /,\s*"_routed_via"\s*:\s*\{[^{}]*\}|"_routed_via"\s*:\s*\{[^{}]*\}\s*,?/g;

/** The same masking, on serialized JSON / SSE / NDJSON text. */
export function maskModelInText(text: string, publicName: string): string {
  const quoted = JSON.stringify(publicName);
  return maskHiddenFieldLines(text, publicName)
    .replace(ROUTED_VIA_RE, '')
    .replace(MODEL_FIELD_RE, (_m, key: string, a: string, b: string) => `"${key}"${a}:${b}${quoted}`);
}

function isTextual(res: Response): boolean {
  const type = String(res.getHeader('content-type') ?? '');
  return type === '' || /json|event-stream|text\//i.test(type);
}

// A dashboard session arrives as X-Dashboard-Token (the Playground, which
// authenticates /v1 with the unified key) or as the Bearer itself (dashboard
// pages calling the shared Ollama /api/embeddings path).
export function hasDashboardSession(req: Request): boolean {
  const header = req.headers['x-dashboard-token'];
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  return [header, bearer].some(token => typeof token === 'string' && token.length > 0 && validateSession(token) !== null);
}

// The model catalog (GET /v1/models, /v1beta/models, /v1/models/:id) lists ids
// clients choose from; it is not a response that reveals who answered.
function isModelCatalog(req: Request): boolean {
  return req.method === 'GET' && /^\/(v1|v1beta)\/models(\/[^:]*)?(\?|$)/.test(req.originalUrl);
}

/**
 * Mount on the inference surfaces. No-op while no public model name is set, on
 * the model catalog (/v1/models), and for dashboard-session requests.
 */
export function modelMaskMiddleware(req: Request, res: Response, next: NextFunction): void {
  const publicName = getPublicModelName();
  if (!publicName || isModelCatalog(req) || hasDashboardSession(req)) {
    next();
    return;
  }

  const setHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) => {
    if (MASKED_HEADERS.has(name.toLowerCase())) return res;
    return setHeader(name, value);
  }) as typeof res.setHeader;

  // Read per call: the brand-model stage sets it after this middleware runs.
  const nameFor = (): string => {
    const local: unknown = res.locals.publicModelName;
    return typeof local === 'string' && local.length > 0 ? local : publicName;
  };

  const json = res.json.bind(res);
  res.json = ((body?: unknown) => {
    const name = nameFor();
    const masked = maskModelInValue(body, name);
    return json(res.statusCode >= 400 ? redactProviderNamesInValue(brandErrorBody(masked, res.statusCode), name) : masked);
  }) as typeof res.json;

  // Error events inside a stream (`{"error": ...}`) get the generic message of
  // a 502 (they are upstream failures) and the same redaction; an escaped
  // quote in generated text never matches the bare `"error"` key.
  const maskText = (text: string): string => {
    const name = nameFor();
    const masked = maskModelInText(text, name);
    if (res.statusCode >= 400) return redactProviderNames(masked, name);
    return masked.includes('"error"') ? redactProviderNames(brandStreamErrors(masked), name) : masked;
  };

  const maskChunk = (chunk: unknown, encoding?: BufferEncoding): unknown => {
    if (chunk == null || !isTextual(res)) return chunk;
    if (typeof chunk === 'string') return maskText(chunk);
    if (Buffer.isBuffer(chunk)) return Buffer.from(maskText(chunk.toString(encoding ?? 'utf8')), 'utf8');
    return chunk;
  };

  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  res.write = ((chunk: unknown, ...rest: unknown[]) => write(maskChunk(chunk, typeof rest[0] === 'string' ? rest[0] as BufferEncoding : undefined), ...rest)) as typeof res.write;

  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  res.end = ((chunk?: unknown, ...rest: unknown[]) => {
    if (chunk == null || typeof chunk === 'function') return end(chunk, ...rest);
    const masked = maskChunk(chunk, typeof rest[0] === 'string' ? rest[0] as BufferEncoding : undefined);
    // res.send() sets Content-Length before calling end(); keep it truthful.
    if (masked !== chunk && !res.headersSent && res.getHeader('content-length') !== undefined) {
      setHeader('Content-Length', Buffer.byteLength(masked as string | Buffer));
    }
    return end(masked, ...rest);
  }) as typeof res.end;

  next();
}
