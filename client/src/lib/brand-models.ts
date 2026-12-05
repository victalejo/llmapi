// Brand models as the dashboard edits them (server: lib/brand-models.ts).

export interface BrandModel {
  id: string
  target: string
  description: string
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
