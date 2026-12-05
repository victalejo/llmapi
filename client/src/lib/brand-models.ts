// Brand models as the dashboard edits them (server: lib/brand-models.ts).

export interface BrandModel {
  id: string
  target: string
  description: string
  /** Persona: system prompt sent with every request to this model. */
  systemPrompt?: string
}

export const MAX_BRAND_SYSTEM_PROMPT_LENGTH = 8000

/** The row as the API takes it: trimmed, and without an empty persona. */
export function toSavedBrandModel(row: BrandModel): BrandModel {
  const persona = row.systemPrompt?.trim() ?? ''
  return {
    id: row.id.trim(),
    target: row.target.trim(),
    description: row.description.trim(),
    ...(persona ? { systemPrompt: persona } : {}),
  }
}

export const BRAND_MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/
export const MAX_BRAND_MODELS = 20
export const TARGET_SUGGESTIONS = ['auto', 'auto:fast', 'auto:smart', 'auto:reliable', 'auto:balanced'] as const

/** The index of the first invalid row, or -1. Ids must be unique and not "auto". */
export function firstInvalidRow(rows: BrandModel[]): number {
  const seen = new Set<string>()
  return rows.findIndex(row => {
    const id = row.id.trim().toLowerCase()
    const bad = !BRAND_MODEL_ID_PATTERN.test(row.id.trim())
      || id === 'auto' || id.startsWith('auto:')
      || !row.target.trim()
      || seen.has(id)
    seen.add(id)
    return bad
  })
}
