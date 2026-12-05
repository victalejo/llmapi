import { getSetting, setSetting } from '../db/index.js';
import { getPublicModelName } from './model-mask.js';

// Text shown on the public portal (/portal). Plain text only: the page escapes
// it, and a blank line starts a new paragraph. Empty plans/contact hide their
// section.

export interface PortalSettings {
  title: string;
  tagline: string;
  plans: string;
  contact: string;
}

export const PORTAL_LIMITS = {
  title: 80,
  tagline: 300,
  plans: 4000,
  contact: 300,
} as const;

const KEYS: Record<keyof PortalSettings, string> = {
  title: 'portal_title',
  tagline: 'portal_tagline',
  plans: 'portal_plans',
  contact: 'portal_contact',
};

function read(key: string): string | undefined {
  try {
    return getSetting(key);
  } catch {
    return undefined;
  }
}

/** The brand word of the public model name ("victalejo-v1" → "Victalejo"). */
export function brandWord(publicName = getPublicModelName()): string {
  const word = publicName.trim().split(/[\s-]+/)[0] ?? '';
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : 'LLM API';
}

export function getPortalSettings(): PortalSettings {
  return {
    title: (read(KEYS.title) ?? '').trim() || brandWord(),
    tagline: (read(KEYS.tagline) ?? '').trim() || 'Una sola API para muchos modelos de IA, compatible con los clientes de OpenAI, Anthropic, Gemini y Ollama que ya usas.',
    plans: (read(KEYS.plans) ?? '').trim(),
    contact: (read(KEYS.contact) ?? '').trim(),
  };
}

/** Save the fields present in `patch`. An empty string restores the default. */
export function setPortalSettings(patch: Partial<PortalSettings>): PortalSettings {
  for (const field of Object.keys(KEYS) as Array<keyof PortalSettings>) {
    const value = patch[field];
    if (value !== undefined) setSetting(KEYS[field], value.trim());
  }
  return getPortalSettings();
}
