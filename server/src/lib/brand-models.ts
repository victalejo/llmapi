import { getSetting, setSetting } from '../db/index.js';
import { getPublicModelName } from './model-mask.js';

// Brand models: the model ids this gateway publishes under its own name
// (victalejo-v1, victalejo-v1-rapido, ...). Each one routes to a target the
// router already understands: 'auto', an 'auto:<axis|profile>' alias, or a
// catalog model id. While a public model name is set ("brand mode"), callers
// that are not the dashboard see only these ids in the model listings, and a
// response names the brand model they asked for.
//
// Stored as JSON in the `brand_models` setting. Until the operator saves a
// list, a default set is derived from the public model name.

export interface BrandModel {
  id: string;
  target: string;
  description: string;
  /** Persona: a system prompt sent with every request to this model
   *  (victalejo-profe, victalejo-sarcastico...). Absent = no persona. */
  systemPrompt?: string;
}

export const BRAND_MODELS_SETTING = 'brand_models';
export const BRAND_MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
export const MAX_BRAND_MODELS = 20;
export const MAX_BRAND_TARGET_LENGTH = 300;
export const MAX_BRAND_DESCRIPTION_LENGTH = 300;
export const MAX_BRAND_SYSTEM_PROMPT_LENGTH = 8000;

export function defaultBrandModels(base: string): BrandModel[] {
  const id = base.trim().toLowerCase().replace(/\s+/g, '-');
  if (!BRAND_MODEL_ID_PATTERN.test(id)) return [];
  return [
    { id, target: 'auto', description: 'Equilibrado: elige el mejor modelo disponible para cada petición.' },
    { id: `${id}-rapido`, target: 'auto:fast', description: 'Prioriza las respuestas más rápidas.' },
    { id: `${id}-pro`, target: 'auto:smart', description: 'Prioriza los modelos más capaces, para tareas difíciles.' },
  ];
}

function isBrandModel(value: unknown): value is BrandModel {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && typeof v.target === 'string'
    && (v.description === undefined || typeof v.description === 'string')
    && (v.systemPrompt === undefined || typeof v.systemPrompt === 'string');
}

/** A brand model in its stored shape: a blank persona is no persona. */
function normalized(id: string, target: string, description: string, systemPrompt: string | undefined): BrandModel {
  const persona = (systemPrompt ?? '').trim();
  return persona ? { id, target, description, systemPrompt: persona } : { id, target, description };
}

/** The saved list, or null when the operator never saved one. */
function storedBrandModels(): BrandModel[] | null {
  let raw: string | undefined;
  try {
    raw = getSetting(BRAND_MODELS_SETTING);
  } catch {
    return null;
  }
  if (raw === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(isBrandModel).map(m => normalized(m.id, m.target, m.description ?? '', m.systemPrompt));
  } catch {
    return null;
  }
}

/** Brand mode is on while a public model name is set. */
export function isBrandMode(): boolean {
  return getPublicModelName().length > 0;
}

/** The effective brand models: saved list, else defaults from the public name. */
export function getBrandModels(): BrandModel[] {
  const stored = storedBrandModels();
  if (stored) return stored;
  const name = getPublicModelName();
  return name ? defaultBrandModels(name) : [];
}

/** Whether the operator saved a custom list (false = defaults in use). */
export function hasCustomBrandModels(): boolean {
  return storedBrandModels() !== null;
}

export function findBrandModel(id: string | null | undefined): BrandModel | null {
  if (!id) return null;
  const wanted = id.trim().toLowerCase();
  return getBrandModels().find(m => m.id.toLowerCase() === wanted) ?? null;
}

export class BrandModelsError extends Error {}

/** Validate and save a list. Returns the saved list. */
export function setBrandModels(models: ReadonlyArray<BrandModel>): BrandModel[] {
  if (models.length > MAX_BRAND_MODELS) {
    throw new BrandModelsError(`At most ${MAX_BRAND_MODELS} brand models.`);
  }
  const seen = new Set<string>();
  const clean = models.map(m => {
    const id = m.id.trim();
    const target = m.target.trim();
    const description = (m.description ?? '').trim();
    if (!BRAND_MODEL_ID_PATTERN.test(id)) {
      throw new BrandModelsError(`Invalid model id "${id}": use letters, digits, ".", "_", ":" or "-" (up to 80).`);
    }
    if (id.toLowerCase() === 'auto' || id.toLowerCase().startsWith('auto:')) {
      throw new BrandModelsError('"auto" is reserved for the router.');
    }
    if (!target || target.length > MAX_BRAND_TARGET_LENGTH) {
      throw new BrandModelsError(`Model "${id}" needs a target (auto, auto:fast, a profile or a model id).`);
    }
    if (description.length > MAX_BRAND_DESCRIPTION_LENGTH) {
      throw new BrandModelsError(`The description of "${id}" is too long.`);
    }
    if ((m.systemPrompt ?? '').trim().length > MAX_BRAND_SYSTEM_PROMPT_LENGTH) {
      throw new BrandModelsError(`The persona prompt of "${id}" is too long (max ${MAX_BRAND_SYSTEM_PROMPT_LENGTH}).`);
    }
    if (seen.has(id.toLowerCase())) throw new BrandModelsError(`Model "${id}" is listed twice.`);
    seen.add(id.toLowerCase());
    return normalized(id, target, description, m.systemPrompt);
  });
  setSetting(BRAND_MODELS_SETTING, JSON.stringify(clean));
  return clean;
}

/** Forget the saved list so the defaults apply again. */
export function resetBrandModels(): void {
  setSetting(BRAND_MODELS_SETTING, '');
  // An empty string is not valid JSON, so storedBrandModels() treats it as unset.
}
