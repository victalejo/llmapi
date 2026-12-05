import { getDb } from '../db/index.js';
import { getBrandModels, isBrandMode } from '../lib/brand-models.js';
import { getPublicModelName } from '../lib/model-mask.js';

// A gateway API key's own request history, for the client portal. Only what
// the caller may see: when, which model THEY asked for, the outcome, tokens
// and timing. Never the provider, the upstream model, the upstream error text
// or the client IP. Failover ladders show once: mid-ladder attempt rows point
// at their terminal row (attempts_request_id) and are skipped.

export type HistoryStatus = 'success' | 'error' | 'canceled';

export interface HistoryEntry {
  id: number;
  /** 'YYYY-MM-DD HH:MM:SS' UTC. */
  createdAt: string;
  model: string;
  type: string;
  status: HistoryStatus;
  /** Short, provider-free outcome text for an error; null on success. */
  message: string | null;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  ttfbMs: number | null;
}

export interface HistoryPage {
  entries: HistoryEntry[];
  /** Pass as `before` to read the next (older) page; null on the last page. */
  nextBefore: number | null;
}

export const HISTORY_DEFAULT_LIMIT = 25;
export const HISTORY_MAX_LIMIT = 100;

const MESSAGES = {
  busy: 'El servicio estaba ocupado. Vuelve a intentarlo en un momento.',
  timeout: 'La respuesta tardó demasiado y se canceló.',
  canceled: 'La petición se canceló antes de terminar.',
  failed: 'No se pudo completar la petición.',
} as const;

interface HistoryRow {
  id: number;
  created_at: string;
  client_model: string | null;
  request_type: string | null;
  status: string;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  ttfb_ms: number | null;
}

/**
 * The model name a client sees for a row: its own id, never the upstream one.
 * `brandIds` maps lower-cased brand ids to their spelling, null outside brand mode.
 */
export function visibleModel(clientModel: string | null, brandIds: ReadonlyMap<string, string> | null, publicName: string): string {
  const asked = (clientModel ?? '').trim();
  if (!brandIds) return asked || 'auto';
  const brand = brandIds.get(asked.toLowerCase());
  if (brand) return brand;
  // 'auto', a catalog id or a pre-column row: a brand gateway shows its public
  // name for anything outside the brand list.
  return publicName || asked || 'auto';
}

/** A provider-free message for a failed row; the raw upstream text is never shown. */
export function outcomeMessage(status: string, error: string | null): string | null {
  if (status === 'success') return null;
  if (status === 'canceled') return MESSAGES.canceled;
  const text = (error ?? '').toLowerCase();
  if (/\b429\b|rate.?limit|too many requests|quota|overloaded|busy/.test(text)) return MESSAGES.busy;
  if (/timeout|timed out|deadline/.test(text)) return MESSAGES.timeout;
  return MESSAGES.failed;
}

function normalizeStatus(status: string): HistoryStatus {
  return status === 'success' || status === 'canceled' ? status : 'error';
}

export function clampHistoryLimit(raw: unknown): number {
  const n = typeof raw === 'string' ? Number.parseInt(raw, 10) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(n) || n <= 0) return HISTORY_DEFAULT_LIMIT;
  return Math.min(HISTORY_MAX_LIMIT, Math.floor(n));
}

export function parseBefore(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d{1,15}$/.test(raw)) return null;
  const n = Number(raw);
  return n > 0 ? n : null;
}

/** Newest first; `before` is an exclusive row id cursor. */
export function getClientRequestHistory(apiKeyId: number, limit: number, before: number | null): HistoryPage {
  const rows = getDb().prepare(`
    SELECT id, created_at, client_model, request_type, status, error,
           input_tokens, output_tokens, latency_ms, ttfb_ms
      FROM requests
     WHERE client_api_key_id = ?
       AND attempts_request_id IS NULL
       AND (? IS NULL OR id < ?)
     ORDER BY id DESC
     LIMIT ?
  `).all(apiKeyId, before, before, limit + 1) as HistoryRow[];

  const brandIds = isBrandMode()
    ? new Map(getBrandModels().map(m => [m.id.toLowerCase(), m.id] as const))
    : null;
  const publicName = brandIds ? getPublicModelName() : '';
  const page = rows.slice(0, limit);
  const entries = page.map((row): HistoryEntry => ({
    id: row.id,
    createdAt: row.created_at,
    model: visibleModel(row.client_model, brandIds, publicName),
    type: row.request_type || 'chat',
    status: normalizeStatus(row.status),
    message: outcomeMessage(row.status, row.error),
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    latencyMs: row.latency_ms,
    ttfbMs: row.ttfb_ms,
  }));
  const nextBefore = rows.length > limit && page.length > 0 ? page[page.length - 1].id : null;
  return { entries, nextBefore };
}
