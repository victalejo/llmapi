import { useSyncExternalStore } from 'react'

// The product name the dashboard shows. The server derives it from the public
// model name (GET /api/auth/status → brand); the last value seen is kept so the
// next load does not flash the generic name first.

const STORAGE_KEY = 'brand.name'
export const GENERIC_BRAND = 'LLM API'

function readStored(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY)?.trim() || GENERIC_BRAND
  } catch {
    return GENERIC_BRAND
  }
}

let current = typeof window === 'undefined' ? GENERIC_BRAND : readStored()
const listeners = new Set<() => void>()

export function getBrand(): string {
  return current
}

export function setBrand(name: string | null | undefined): void {
  const next = name?.trim() || GENERIC_BRAND
  if (typeof document !== 'undefined') document.title = `${next} · Dashboard`
  if (next === current) return
  current = next
  try {
    window.localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // Storage blocked: the name still applies for this page load.
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBrand(): string {
  return useSyncExternalStore(subscribe, getBrand, getBrand)
}
