import { getDb } from '../db/index.js';

// Limits per client API key (client_profiles row): daily and monthly caps on
// requests and tokens, an expiry, and the models the key may call. 0 / null
// means "no limit". Usage comes from api_key_usage_hourly, the durable roll-up
// written with every logged request, so a cap counts every attempt the key
// made (successful or not) in the current UTC day / month.

export interface ClientKeyLimits {
  dailyRequestCap: number;
  dailyTokenCap: number;
  monthlyRequestCap: number;
  monthlyTokenCap: number;
  /** ISO timestamp; null = never expires. */
  expiresAt: string | null;
  /** Model ids the key may call; empty = any model. */
  allowedModels: string[];
}

export interface UsageWindow {
  requests: number;
  tokens: number;
}

export interface ClientKeyUsage {
  today: UsageWindow;
  month: UsageWindow;
}

export type LimitVerdict =
  | { allowed: true }
  | { allowed: false; status: 401 | 429; code: LimitCode; message: string; retryAfterSec?: number };

export type LimitCode =
  | 'key_expired'
  | 'daily_request_cap'
  | 'daily_token_cap'
  | 'monthly_request_cap'
  | 'monthly_token_cap';

export const NO_LIMITS: ClientKeyLimits = Object.freeze({
  dailyRequestCap: 0,
  dailyTokenCap: 0,
  monthlyRequestCap: 0,
  monthlyTokenCap: 0,
  expiresAt: null,
  allowedModels: [],
}) as ClientKeyLimits;

export const MAX_ALLOWED_MODELS = 100;
export const MAX_MODEL_ID_LENGTH = 300;

interface LimitsRow {
  daily_request_cap: number | null;
  daily_token_cap: number | null;
  monthly_request_cap: number | null;
  monthly_token_cap: number | null;
  expires_at: string | null;
  allowed_models: string | null;
}

export function parseAllowedModels(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
}

export function limitsFromRow(row: Partial<LimitsRow> | undefined): ClientKeyLimits {
  if (!row) return { ...NO_LIMITS, allowedModels: [] };
  return {
    dailyRequestCap: Math.max(0, row.daily_request_cap ?? 0),
    dailyTokenCap: Math.max(0, row.daily_token_cap ?? 0),
    monthlyRequestCap: Math.max(0, row.monthly_request_cap ?? 0),
    monthlyTokenCap: Math.max(0, row.monthly_token_cap ?? 0),
    expiresAt: row.expires_at ?? null,
    allowedModels: parseAllowedModels(row.allowed_models),
  };
}

export function getClientKeyLimits(profileId: number): ClientKeyLimits {
  const row = getDb().prepare(`
    SELECT daily_request_cap, daily_token_cap, monthly_request_cap, monthly_token_cap, expires_at, allowed_models
    FROM client_profiles WHERE id = ?
  `).get(profileId) as LimitsRow | undefined;
  return limitsFromRow(row);
}

export function hasAnyCap(limits: ClientKeyLimits): boolean {
  return limits.dailyRequestCap > 0 || limits.dailyTokenCap > 0
    || limits.monthlyRequestCap > 0 || limits.monthlyTokenCap > 0;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 'YYYY-MM-DD 00:00:00' of the UTC day containing `now`, in the roll-up's hour format. */
export function utcDayStart(now: number): string {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} 00:00:00`;
}

/** 'YYYY-MM-01 00:00:00' of the UTC month containing `now`. */
export function utcMonthStart(now: number): string {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01 00:00:00`;
}

export function secondsUntilNextUtcDay(now: number): number {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now) / 1000));
}

export function secondsUntilNextUtcMonth(now: number): number {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - now) / 1000));
}

function usageSince(profileId: number, since: string): UsageWindow {
  const row = getDb().prepare(`
    SELECT COALESCE(SUM(total_requests), 0) AS requests,
           COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens
    FROM api_key_usage_hourly
    WHERE client_api_key_id = ? AND hour >= ?
  `).get(profileId, since) as { requests: number; tokens: number };
  return { requests: Number(row.requests), tokens: Number(row.tokens) };
}

export function getClientKeyUsage(profileId: number, now = Date.now()): ClientKeyUsage {
  return {
    today: usageSince(profileId, utcDayStart(now)),
    month: usageSince(profileId, utcMonthStart(now)),
  };
}

export function isExpired(limits: ClientKeyLimits, now = Date.now()): boolean {
  if (!limits.expiresAt) return false;
  const at = Date.parse(limits.expiresAt);
  return Number.isFinite(at) && at <= now;
}

/** Whether a request for `model` (already lower-cased or not) is permitted. */
export function isModelAllowed(limits: ClientKeyLimits, model: string | null | undefined): boolean {
  if (limits.allowedModels.length === 0) return true;
  if (!model) return true;
  const wanted = model.trim().toLowerCase();
  return limits.allowedModels.some(id => id.trim().toLowerCase() === wanted);
}

/**
 * Admission check for one inference request. Expiry first (401, the key no
 * longer authenticates), then the daily caps, then the monthly ones (429 with
 * the seconds until that window resets).
 */
export function checkClientKeyAdmission(
  limits: ClientKeyLimits,
  usage: () => ClientKeyUsage,
  now = Date.now(),
): LimitVerdict {
  if (isExpired(limits, now)) {
    return { allowed: false, status: 401, code: 'key_expired', message: 'This API key has expired.' };
  }
  if (!hasAnyCap(limits)) return { allowed: true };

  const { today, month } = usage();
  const daily = secondsUntilNextUtcDay(now);
  const monthly = secondsUntilNextUtcMonth(now);
  if (limits.dailyRequestCap > 0 && today.requests >= limits.dailyRequestCap) {
    return capped('daily_request_cap', `Daily request limit reached (${limits.dailyRequestCap}). It resets at 00:00 UTC.`, daily);
  }
  if (limits.dailyTokenCap > 0 && today.tokens >= limits.dailyTokenCap) {
    return capped('daily_token_cap', `Daily token limit reached (${limits.dailyTokenCap}). It resets at 00:00 UTC.`, daily);
  }
  if (limits.monthlyRequestCap > 0 && month.requests >= limits.monthlyRequestCap) {
    return capped('monthly_request_cap', `Monthly request limit reached (${limits.monthlyRequestCap}). It resets on the 1st (UTC).`, monthly);
  }
  if (limits.monthlyTokenCap > 0 && month.tokens >= limits.monthlyTokenCap) {
    return capped('monthly_token_cap', `Monthly token limit reached (${limits.monthlyTokenCap}). It resets on the 1st (UTC).`, monthly);
  }
  return { allowed: true };
}

function capped(code: LimitCode, message: string, retryAfterSec: number): LimitVerdict {
  return { allowed: false, status: 429, code, message, retryAfterSec };
}

/** Daily usage for the last `days` UTC days, oldest first, zero-filled. */
export function getDailyUsageSeries(profileId: number, days: number, now = Date.now()): Array<{ day: string } & UsageWindow> {
  const start = utcDayStart(now - (days - 1) * 86_400_000);
  const rows = getDb().prepare(`
    SELECT substr(hour, 1, 10) AS day,
           SUM(total_requests) AS requests,
           SUM(input_tokens + output_tokens) AS tokens
    FROM api_key_usage_hourly
    WHERE client_api_key_id = ? AND hour >= ?
    GROUP BY day
  `).all(profileId, start) as Array<{ day: string; requests: number; tokens: number }>;
  const byDay = new Map(rows.map(r => [r.day, r]));
  return Array.from({ length: days }, (_, i) => {
    const day = utcDayStart(now - (days - 1 - i) * 86_400_000).slice(0, 10);
    const row = byDay.get(day);
    return { day, requests: Number(row?.requests ?? 0), tokens: Number(row?.tokens ?? 0) };
  });
}
