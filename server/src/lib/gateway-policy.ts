import type { NextFunction, Request, Response } from 'express';
import { getDb, getUnifiedApiKey } from '../db/index.js';
import {
  checkClientKeyAdmission,
  getClientKeyUsage,
  hasAnyCap,
  isModelAllowed,
  limitsFromRow,
  type ClientKeyLimits,
  type ClientKeyUsage,
} from '../services/client-key-limits.js';
import { hasClientKeyPrefix } from './api-key-prefix.js';
import { setRequestClientModel, setRequestPersonaPrompt } from './client-context.js';
import { findBrandModel, getBrandModels, isBrandMode, type BrandModel } from './brand-models.js';
import { getPublicModelName, hasDashboardSession } from './model-mask.js';
import { redactProviderNamesInValue } from './provider-name-redaction.js';
import { hashClientProfileKey, timingSafeStringEqual } from './system-prompt.js';
import { validateUrlToken } from '../services/url-tokens.js';
import { extractApiToken } from '../routes/proxy.js';

// One stage in front of every inference surface (OpenAI /v1, Anthropic /v1,
// Gemini /v1beta, Ollama /api/*), so the rules below hold whichever wire
// format a client speaks, without each route repeating them:
//
//  1. Client-key limits: an expired key is refused (401); a key over a daily or
//     monthly cap is refused (429 + Retry-After); a key restricted to some
//     models may only call those (403). The unified key has no limits.
//  2. Brand models: `victalejo-v1-rapido` and friends are rewritten to their
//     router target (auto:fast...) before the route sees the request, and the
//     response names the brand model (res.locals.publicModelName).
//  3. Brand catalog: in brand mode the model listings show only the brand
//     models (for a restricted key, only those it may call). The dashboard
//     still sees the real catalog.
//
// Authentication itself stays with each route: a request whose token is not a
// known key passes through untouched and gets the route's own 401.

// /v1/t/<token>/... is the same API for clients that cannot set headers; the
// token in the path stands in for the unified key (routes/url-tokens.ts).
const URL_TOKEN_PATH = /^\/v1\/t\/([^/]+)(\/.*)?$/i;

const OLLAMA_PATHS: ReadonlySet<string> = new Set(['/api/chat', '/api/generate', '/api/embed', '/api/embeddings', '/api/show']);
// Express matches routes case-insensitively and ignores a trailing slash, so
// every path test here does too (see apiPath / surfacePath): otherwise
// /V1/chat/completions or /v1/models/ would reach a route while skipping this
// stage.
const GEMINI_MODEL_PATH = /^\/v1beta\/models\/(.+?)(:[A-Za-z]+)?$/i;
const OPENAI_MODEL_RETRIEVE = /^\/v1\/models\/(.+)$/i;

type Caller =
  | { kind: 'none' }
  | { kind: 'unified' }
  | { kind: 'client'; id: number; limits: ClientKeyLimits };

interface ClientRow {
  id: number;
  enabled: number;
  daily_request_cap: number | null;
  daily_token_cap: number | null;
  monthly_request_cap: number | null;
  monthly_token_cap: number | null;
  expires_at: string | null;
  allowed_models: string | null;
}

/** decodeURIComponent that never throws: a malformed escape stays as typed. */
function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The request path with a /v1/t/<token> prefix folded back to /v1. */
function apiPath(req: Request): string {
  const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
  const match = URL_TOKEN_PATH.exec(path);
  return match ? `/v1${match[2] ?? ''}` : path;
}

/** apiPath, lower-cased: the form every surface/listing comparison uses. */
function surfacePath(req: Request): string {
  return apiPath(req).toLowerCase();
}

/** Replace the model id segment `raw` that follows /models/ in req.url. */
function replaceModelSegment(req: Request, raw: string, next: string): void {
  const needle = `/models/${raw}`.toLowerCase();
  const at = req.url.toLowerCase().indexOf(needle);
  if (at < 0) return;
  const start = at + '/models/'.length;
  req.url = req.url.slice(0, start) + next + req.url.slice(start + raw.length);
}

function urlTokenOf(req: Request): string | undefined {
  return URL_TOKEN_PATH.exec(req.path)?.[1];
}

function isPolicySurface(path: string): boolean {
  return path.startsWith('/v1/') || path === '/v1' || path.startsWith('/v1beta/') || OLLAMA_PATHS.has(path) || path === '/api/tags';
}


// The same extraction every route authenticates with (routes/proxy.ts), so the
// identity checked here is always the one the route then authorizes. Gemini
// alone also accepts ?key= when no header carries a key.
function tokenOf(req: Request): string | undefined {
  const header = extractApiToken(req);
  if (header) return header;
  const query = surfacePath(req).startsWith('/v1beta/') && typeof req.query.key === 'string' ? req.query.key.trim() : '';
  return query || undefined;
}

function identify(token: string | undefined): Caller {
  if (!token) return { kind: 'none' };
  let unified = '';
  try {
    unified = getUnifiedApiKey();
  } catch {
    return { kind: 'none' };
  }
  if (unified && timingSafeStringEqual(token, unified)) return { kind: 'unified' };
  if (!hasClientKeyPrefix(token)) return { kind: 'none' };
  const row = getDb().prepare(`
    SELECT id, enabled, daily_request_cap, daily_token_cap, monthly_request_cap,
           monthly_token_cap, expires_at, allowed_models
    FROM client_profiles WHERE token_hash = ?
  `).get(hashClientProfileKey(token)) as ClientRow | undefined;
  if (!row || !row.enabled) return { kind: 'none' };
  return { kind: 'client', id: row.id, limits: limitsFromRow(row) };
}

/** The model a request asks for, and how to replace it. */
interface ModelSlot {
  model: string | null;
  replace: (next: string) => void;
}

/**
 * A POST whose body this stage cannot read: multipart uploads (audio
 * transcription) are parsed later, inside their route, so the model they name
 * is not known here.
 */
function hasUnreadableBody(req: Request): boolean {
  if (req.method !== 'POST') return false;
  const type = String(req.headers['content-type'] ?? '');
  if (type === '') return false;
  // The media type alone, without parameters: "multipart/form-data; x=json"
  // is multipart, not JSON.
  const media = type.split(';')[0].trim().toLowerCase();
  return !(media === 'application/json' || media.endsWith('+json'));
}

function modelSlot(req: Request): ModelSlot | null {
  const path = apiPath(req);
  if (req.method === 'POST' && req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    const body = req.body as Record<string, unknown>;
    const gemini = path.toLowerCase().startsWith('/v1beta/') ? GEMINI_MODEL_PATH.exec(path) : null;
    if (gemini) {
      const current = safeDecode(gemini[1]).replace(/^models\//i, '');
      return {
        model: current,
        replace: next => replaceModelSegment(req, gemini[1], next),
      };
    }
    const model = typeof body.model === 'string' ? body.model : null;
    return { model, replace: next => { body.model = next; } };
  }
  return null;
}

const NO_CAPS = { dailyRequestCap: 0, dailyTokenCap: 0, monthlyRequestCap: 0, monthlyTokenCap: 0 } as const;

function isInference(req: Request): boolean {
  return req.method === 'POST';
}

function deny(res: Response, status: number, code: string, message: string, retryAfterSec?: number): void {
  if (retryAfterSec !== undefined) res.setHeader('Retry-After', String(retryAfterSec));
  const type = status === 401 ? 'authentication_error' : status === 403 ? 'permission_error' : 'rate_limit_error';
  res.status(status).json({ error: { message, type, code } });
}

// ── Brand catalog ───────────────────────────────────────────────────────────

const LIST_KEYS = ['data', 'models'] as const;

function itemId(item: Record<string, unknown>): string {
  for (const key of ['id', 'slug', 'model', 'name']) {
    const value = item[key];
    if (typeof value === 'string') return value.replace(/^models\//, '');
  }
  return '';
}

function ownerOf(publicName: string): string {
  return publicName.trim().toLowerCase().split(/[\s-]+/)[0] || publicName;
}

/** A catalog entry for `brand`, shaped like `template` (the route's `auto` entry). */
export function brandEntry(template: Record<string, unknown>, brand: BrandModel, publicName: string): Record<string, unknown> {
  const owner = ownerOf(publicName);
  const entry: Record<string, unknown> = { ...template };
  for (const key of ['id', 'slug', 'model', 'root']) {
    if (key in entry) entry[key] = brand.id;
  }
  if (typeof entry.name === 'string') entry.name = entry.name.startsWith('models/') ? `models/${brand.id}` : brand.id;
  for (const key of ['display_name', 'displayName']) {
    if (key in entry) entry[key] = brand.id;
  }
  if ('description' in entry) entry.description = brand.description || brand.id;
  if ('owned_by' in entry) entry.owned_by = owner;
  if ('parent' in entry) entry.parent = null;
  if (entry.details && typeof entry.details === 'object') {
    entry.details = { ...(entry.details as Record<string, unknown>), format: owner, family: owner, families: [owner], parent_model: '' };
  }
  return redactProviderNamesInValue(entry, publicName) as Record<string, unknown>;
}

function brandModelsFor(caller: Caller): BrandModel[] {
  const all = getBrandModels();
  return caller.kind === 'client' ? all.filter(m => isModelAllowed(caller.limits, m.id)) : all;
}

/** Replace a listing body's model array with the brand models. */
export function brandListing(body: unknown, brands: BrandModel[], publicName: string): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const record = body as Record<string, unknown>;
  const listKey = LIST_KEYS.find(key => Array.isArray(record[key]));
  if (!listKey) return body;
  const items = (record[listKey] as unknown[]).filter((i): i is Record<string, unknown> => !!i && typeof i === 'object');
  const template = items.find(i => itemId(i) === 'auto') ?? items[0] ?? { id: 'auto', object: 'model' };
  const data = brands.map(brand => brandEntry(template, brand, publicName));
  const out: Record<string, unknown> = { ...record, [listKey]: data };
  if ('first_id' in out) out.first_id = data.length ? brands[0].id : null;
  if ('last_id' in out) out.last_id = data.length ? brands[brands.length - 1].id : null;
  if ('has_more' in out) out.has_more = false;
  return out;
}

function isListing(req: Request): boolean {
  const path = surfacePath(req);
  return req.method === 'GET' && (
    path === '/v1/models' || path === '/v1/codex/models' || path === '/v1beta/models' || path === '/api/tags'
  );
}

function retrieveTarget(req: Request): { id: string; rewrite: (to: string) => void } | null {
  if (req.method !== 'GET') return null;
  const path = apiPath(req);
  const lower = path.toLowerCase();
  const match = OPENAI_MODEL_RETRIEVE.exec(path) ?? (lower.startsWith('/v1beta/models/') ? GEMINI_MODEL_PATH.exec(path) : null);
  if (!match || lower === '/v1/models' || lower.startsWith('/v1/codex/')) return null;
  const raw = match[1];
  const id = safeDecode(raw).replace(/^models\//i, '');
  return { id, rewrite: to => replaceModelSegment(req, raw, to) };
}

function serveBrandCatalog(req: Request, res: Response, caller: Caller, publicName: string): 'handled' | 'continue' {
  if (isListing(req)) {
    const brands = brandModelsFor(caller);
    const json = res.json.bind(res);
    res.json = ((body?: unknown) => json(res.statusCode < 400 ? brandListing(body, brands, publicName) : body)) as typeof res.json;
    return 'continue';
  }
  const retrieve = retrieveTarget(req);
  if (!retrieve) return 'continue';
  const brand = brandModelsFor(caller).find(m => m.id.toLowerCase() === retrieve.id.toLowerCase());
  if (!brand) {
    // Only brand models exist for this caller.
    res.status(404).json({ error: { message: `Model not found: ${retrieve.id}`, type: 'invalid_request_error', code: 'model_not_found', param: 'id' } });
    return 'handled';
  }
  retrieve.rewrite('auto');
  const json = res.json.bind(res);
  res.json = ((body?: unknown) => {
    if (res.statusCode >= 400 || !body || typeof body !== 'object' || Array.isArray(body)) return json(body);
    return json(brandEntry(body as Record<string, unknown>, brand, publicName));
  }) as typeof res.json;
  return 'continue';
}

// ── Middleware ──────────────────────────────────────────────────────────────

// Requests a client key has in flight. Usage reaches api_key_usage_hourly only
// when a request finishes, so without this a burst of concurrent requests would
// all be admitted under a request cap. Tokens are only known afterwards: a
// token cap can be overshot by the requests already running when it is hit.
const inFlight = new Map<number, number>();

function reserve(id: number, res: Response): void {
  inFlight.set(id, (inFlight.get(id) ?? 0) + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const left = (inFlight.get(id) ?? 1) - 1;
    if (left > 0) inFlight.set(id, left);
    else inFlight.delete(id);
  };
  res.once('finish', release);
  res.once('close', release);
}

function usageWithInFlight(id: number): ClientKeyUsage {
  const usage = getClientKeyUsage(id);
  const pending = inFlight.get(id) ?? 0;
  if (pending === 0) return usage;
  return {
    today: { ...usage.today, requests: usage.today.requests + pending },
    month: { ...usage.month, requests: usage.month.requests + pending },
  };
}

/** Requests a key has running right now (tests). */
export function inFlightCount(id: number): number {
  return inFlight.get(id) ?? 0;
}

export function gatewayPolicyMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!isPolicySurface(surfacePath(req))) {
    next();
    return;
  }
  const urlToken = urlTokenOf(req);
  // A valid URL token is the unified key in another form; an invalid one is
  // left to the URL-token router to refuse.
  const caller: Caller = urlToken !== undefined
    ? (validateUrlToken(urlToken) ? { kind: 'unified' } : { kind: 'none' })
    : identify(tokenOf(req));
  const brandMode = isBrandMode();
  const dashboard = brandMode && hasDashboardSession(req);

  if (caller.kind === 'client') {
    // Caps count inference only; listing models never spends them. Expiry
    // applies to everything.
    const inference = isInference(req);
    const limits = inference ? caller.limits : { ...caller.limits, ...NO_CAPS };
    const verdict = checkClientKeyAdmission(limits, () => usageWithInFlight(caller.id));
    if (!verdict.allowed) {
      deny(res, verdict.status, verdict.code, verdict.message, verdict.retryAfterSec);
      return;
    }
    if (caller.limits.allowedModels.length > 0 && hasUnreadableBody(req)) {
      deny(res, 403, 'model_not_allowed', `This API key is limited to: ${caller.limits.allowedModels.join(', ')}. This endpoint is not available to it.`);
      return;
    }
    if (inference && hasAnyCap(caller.limits)) reserve(caller.id, res);
  }

  if (brandMode && !dashboard && caller.kind !== 'none') {
    const publicName = getPublicModelName();
    if (serveBrandCatalog(req, res, caller, publicName) === 'handled') return;
  }

  const slot = modelSlot(req);
  if (slot) {
    if (caller.kind === 'client' && caller.limits.allowedModels.length > 0) {
      if (!slot.model || slot.model.trim().toLowerCase() === 'auto') {
        // No choice made: use the first model this key may call.
        slot.replace(caller.limits.allowedModels[0]);
        slot.model = caller.limits.allowedModels[0];
      } else if (!isModelAllowed(caller.limits, slot.model)) {
        deny(res, 403, 'model_not_allowed', `This API key cannot use model '${slot.model}'. Allowed: ${caller.limits.allowedModels.join(', ')}.`);
        return;
      }
    }
    setRequestClientModel(slot.model);
    const brand = brandMode ? findBrandModel(slot.model) : null;
    if (brand) {
      slot.replace(brand.target);
      res.locals.publicModelName = brand.id;
      setRequestPersonaPrompt(brand.systemPrompt);
    }
  }
  next();
}
