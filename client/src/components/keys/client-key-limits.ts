// Limits a client API key can carry (server: services/client-key-limits.ts).
// 0 = no cap; expiresAt null = never expires; allowedModels [] = any model.

export interface ClientKeyLimits {
  dailyRequestCap: number
  dailyTokenCap: number
  monthlyRequestCap: number
  monthlyTokenCap: number
  expiresAt: string | null
  allowedModels: string[]
}

export interface UsageWindow {
  requests: number
  tokens: number
}

export interface ClientKeyUsage {
  today: UsageWindow
  month: UsageWindow
}

/** The editor's form state: every field as the text the user typed. */
export interface LimitsForm {
  dailyRequestCap: string
  dailyTokenCap: string
  monthlyRequestCap: string
  monthlyTokenCap: string
  /** YYYY-MM-DD, or '' for no expiry. */
  expiresOn: string
  /** Comma-separated model ids, or '' for any model. */
  allowedModels: string
}

export const CAP_FIELDS = ['dailyRequestCap', 'dailyTokenCap', 'monthlyRequestCap', 'monthlyTokenCap'] as const
export type CapField = typeof CAP_FIELDS[number]

const MAX_CAP = 1_000_000_000

export function limitsToForm(limits: ClientKeyLimits | undefined): LimitsForm {
  const cap = (value: number | undefined) => (value && value > 0 ? String(value) : '')
  return {
    dailyRequestCap: cap(limits?.dailyRequestCap),
    dailyTokenCap: cap(limits?.dailyTokenCap),
    monthlyRequestCap: cap(limits?.monthlyRequestCap),
    monthlyTokenCap: cap(limits?.monthlyTokenCap),
    expiresOn: limits?.expiresAt ? limits.expiresAt.slice(0, 10) : '',
    allowedModels: (limits?.allowedModels ?? []).join(', '),
  }
}

export function parseModelList(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of text.split(/[,\n]/)) {
    const id = raw.trim()
    if (!id || seen.has(id.toLowerCase())) continue
    seen.add(id.toLowerCase())
    out.push(id)
  }
  return out
}

export type FormResult =
  | { ok: true; limits: ClientKeyLimits }
  | { ok: false; field: keyof LimitsForm }

/** Validate the form. A key expires at the end of the chosen day (UTC). */
export function formToLimits(form: LimitsForm): FormResult {
  const limits: ClientKeyLimits = {
    dailyRequestCap: 0,
    dailyTokenCap: 0,
    monthlyRequestCap: 0,
    monthlyTokenCap: 0,
    expiresAt: null,
    allowedModels: parseModelList(form.allowedModels),
  }
  for (const field of CAP_FIELDS) {
    const text = form[field].replace(/[\s_.,]/g, '')
    if (!text) continue
    if (!/^\d+$/.test(text) || Number(text) > MAX_CAP) return { ok: false, field }
    limits[field] = Number(text)
  }
  if (form.expiresOn) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.expiresOn) || Number.isNaN(Date.parse(`${form.expiresOn}T23:59:59Z`))) {
      return { ok: false, field: 'expiresOn' }
    }
    limits.expiresAt = `${form.expiresOn}T23:59:59.000Z`
  }
  return { ok: true, limits }
}

/** Toggle one model id in the comma-separated list. */
export function toggleModel(text: string, id: string): string {
  const list = parseModelList(text)
  const has = list.some(m => m.toLowerCase() === id.toLowerCase())
  return (has ? list.filter(m => m.toLowerCase() !== id.toLowerCase()) : [...list, id]).join(', ')
}

export function hasLimits(limits: ClientKeyLimits | undefined): boolean {
  if (!limits) return false
  return CAP_FIELDS.some(f => limits[f] > 0) || limits.expiresAt !== null || limits.allowedModels.length > 0
}
