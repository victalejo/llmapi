import { getPublicModelName } from './model-mask.js';

// The product name shown to callers and in the dashboard, derived from the
// public model name ("victalejo-v1" → "Victalejo"). Generic when no public
// name is set, so no upstream project name is ever shown.

export const GENERIC_PRODUCT_NAME = 'LLM API';

/** The brand word of a public model name ("victalejo-v1" → "Victalejo"). */
export function brandWord(publicName = safePublicName()): string {
  const word = publicName.trim().split(/[\s-]+/)[0] ?? '';
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : GENERIC_PRODUCT_NAME;
}

export function productName(): string {
  return brandWord();
}

/** Lower-case identifier form ("victalejo", or "llm-api"), for owned_by and similar fields. */
export function productSlug(): string {
  return productName().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'llm-api';
}

function safePublicName(): string {
  try {
    return getPublicModelName();
  } catch {
    return '';
  }
}
