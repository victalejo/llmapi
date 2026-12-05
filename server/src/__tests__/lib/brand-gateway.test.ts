import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initDb, setSetting } from '../../db/index.js';
import {
  BRAND_MODELS_SETTING,
  BrandModelsError,
  defaultBrandModels,
  findBrandModel,
  getBrandModels,
  MAX_BRAND_SYSTEM_PROMPT_LENGTH,
  setBrandModels,
} from '../../lib/brand-models.js';
import { setPublicModelName } from '../../lib/model-mask.js';
import {
  brandErrorBody,
  buildTermRegex,
  genericErrorMessage,
  GENERIC_ERROR_MESSAGES,
} from '../../lib/provider-name-redaction.js';
import { brandEntry, brandListing } from '../../lib/gateway-policy.js';
import {
  checkClientKeyAdmission,
  isModelAllowed,
  limitsFromRow,
  NO_LIMITS,
  parseAllowedModels,
  secondsUntilNextUtcDay,
  secondsUntilNextUtcMonth,
  utcDayStart,
  utcMonthStart,
} from '../../services/client-key-limits.js';

beforeAll(() => {
  initDb(':memory:');
});

beforeEach(() => {
  setPublicModelName('');
  setSetting(BRAND_MODELS_SETTING, '');
});

describe('brand models', () => {
  it('derives three defaults from the public name', () => {
    expect(defaultBrandModels('Victalejo v1').map(m => [m.id, m.target])).toEqual([
      ['victalejo-v1', 'auto'],
      ['victalejo-v1-rapido', 'auto:fast'],
      ['victalejo-v1-pro', 'auto:smart'],
    ]);
  });

  it('is empty without a public name and finds models case-insensitively', () => {
    expect(getBrandModels()).toEqual([]);
    setPublicModelName('victalejo-v1');
    expect(findBrandModel('VICTALEJO-V1-PRO')?.target).toBe('auto:smart');
    expect(findBrandModel('llama-3')).toBeNull();
  });

  it('validates saved lists', () => {
    expect(() => setBrandModels([{ id: 'has space', target: 'auto', description: '' }])).toThrow(BrandModelsError);
    expect(() => setBrandModels([{ id: 'auto:x', target: 'auto', description: '' }])).toThrow(BrandModelsError);
    expect(() => setBrandModels([{ id: 'ok', target: ' ', description: '' }])).toThrow(BrandModelsError);
    expect(setBrandModels([{ id: ' vic ', target: ' auto:fast ', description: ' d ' }])).toEqual([{ id: 'vic', target: 'auto:fast', description: 'd' }]);
    expect(getBrandModels()).toEqual([{ id: 'vic', target: 'auto:fast', description: 'd' }]);
  });

  it('keeps an optional persona prompt, trimmed, and drops a blank one', () => {
    const saved = setBrandModels([
      { id: 'vic-profe', target: 'auto', description: '', systemPrompt: '  Eres un profesor paciente.  ' },
      { id: 'vic', target: 'auto', description: '', systemPrompt: '   ' },
    ]);
    expect(saved[0]).toEqual({ id: 'vic-profe', target: 'auto', description: '', systemPrompt: 'Eres un profesor paciente.' });
    expect(saved[1]).toEqual({ id: 'vic', target: 'auto', description: '' });
    expect(findBrandModel('vic-profe')?.systemPrompt).toBe('Eres un profesor paciente.');
  });

  it('refuses a persona prompt that is too long', () => {
    expect(() => setBrandModels([{ id: 'vic', target: 'auto', description: '', systemPrompt: 'x'.repeat(MAX_BRAND_SYSTEM_PROMPT_LENGTH + 1) }]))
      .toThrow(BrandModelsError);
  });
});

describe('client key limits', () => {
  const now = Date.UTC(2026, 11, 4, 22, 30, 0);
  const usage = (requests: number, tokens: number) => () => ({ today: { requests, tokens }, month: { requests, tokens } });

  it('formats the UTC windows like the hourly roll-up', () => {
    expect(utcDayStart(now)).toBe('2026-12-04 00:00:00');
    expect(utcMonthStart(now)).toBe('2026-12-01 00:00:00');
    expect(secondsUntilNextUtcDay(now)).toBe(90 * 60);
    expect(secondsUntilNextUtcMonth(Date.UTC(2026, 11, 31, 23, 59, 0))).toBe(60);
  });

  it('parses stored rows defensively', () => {
    expect(parseAllowedModels('not json')).toEqual([]);
    expect(parseAllowedModels('["a", 3, ""]')).toEqual(['a']);
    expect(limitsFromRow({ daily_request_cap: -5, allowed_models: null })).toMatchObject({ dailyRequestCap: 0, allowedModels: [] });
  });

  it('admits without caps and never reads usage', () => {
    const verdict = checkClientKeyAdmission(NO_LIMITS, () => { throw new Error('should not read usage'); }, now);
    expect(verdict.allowed).toBe(true);
  });

  it('checks expiry, then daily, then monthly caps', () => {
    expect(checkClientKeyAdmission({ ...NO_LIMITS, expiresAt: '2026-12-04T22:00:00Z' }, usage(0, 0), now))
      .toMatchObject({ allowed: false, status: 401, code: 'key_expired' });
    expect(checkClientKeyAdmission({ ...NO_LIMITS, dailyTokenCap: 100 }, usage(1, 100), now))
      .toMatchObject({ allowed: false, status: 429, code: 'daily_token_cap', retryAfterSec: 90 * 60 });
    expect(checkClientKeyAdmission({ ...NO_LIMITS, monthlyRequestCap: 10 }, usage(10, 0), now))
      .toMatchObject({ allowed: false, code: 'monthly_request_cap' });
    expect(checkClientKeyAdmission({ ...NO_LIMITS, monthlyRequestCap: 10 }, usage(9, 0), now).allowed).toBe(true);
  });

  it('matches allowed models case-insensitively; an empty list allows all', () => {
    expect(isModelAllowed(NO_LIMITS, 'anything')).toBe(true);
    const limits = { ...NO_LIMITS, allowedModels: ['Vic-Pro'] };
    expect(isModelAllowed(limits, 'vic-pro')).toBe(true);
    expect(isModelAllowed(limits, 'vic')).toBe(false);
  });
});

describe('provider name redaction', () => {
  it('matches whole terms, longest first, including after a slash', () => {
    const re = buildTermRegex(['groq', 'llama-3.3-70b', 'llama', 'ab'])!;
    expect('groq/llama-3.3-70b and llamas'.replace(re, 'X')).toBe('X/X and llamas');
    expect(buildTermRegex(['custom', 'ab'])).toBeNull();
  });

  it('replaces routing failures with a short message and keeps the gateway own errors', () => {
    expect(genericErrorMessage(429, 'rate_limit_exceeded')).toBe(GENERIC_ERROR_MESSAGES.busy);
    expect(genericErrorMessage(429, 'daily_request_cap')).toBeNull();
    expect(genericErrorMessage(502, undefined)).toBe(GENERIC_ERROR_MESSAGES.failed);
    expect(genericErrorMessage(400, 'provider_rejected_request')).toBe(GENERIC_ERROR_MESSAGES.rejected);
    expect(genericErrorMessage(404, 'model_not_found')).toBeNull();

    const body = { error: { message: 'Attempt trail: groq…', type: 'rate_limit_error', code: 'rate_limit_exceeded', pausedKeyCount: 1 }, execution_id: 'x' };
    expect(brandErrorBody(body, 429)).toEqual({
      error: { message: GENERIC_ERROR_MESSAGES.busy, type: 'rate_limit_error', code: 'rate_limit_exceeded' },
      execution_id: 'x',
    });
  });
});

describe('brand catalog entries', () => {
  const brand = { id: 'vic-pro', target: 'auto:smart', description: 'Smart' };

  it('reshapes each wire format from its auto entry', () => {
    expect(brandEntry({ id: 'auto', object: 'model', owned_by: 'freellmapi', name: 'Auto (router)' }, brand, 'victalejo-v1'))
      .toEqual({ id: 'vic-pro', object: 'model', owned_by: 'victalejo', name: 'vic-pro' });
    expect(brandEntry({ name: 'models/auto', displayName: 'Auto', description: 'FreeLLMAPI picks' }, brand, 'victalejo-v1'))
      .toEqual({ name: 'models/vic-pro', displayName: 'vic-pro', description: 'Smart' });
    expect(brandEntry({ name: 'auto', model: 'auto', details: { format: 'freellmapi', family: 'freellmapi' } }, brand, 'victalejo-v1'))
      .toMatchObject({ name: 'vic-pro', model: 'vic-pro', details: { format: 'victalejo', family: 'victalejo', families: ['victalejo'] } });
  });

  it('replaces the listing array and fixes Anthropic paging ids', () => {
    const listed = brandListing({ data: [{ id: 'llama' }, { id: 'auto', type: 'model' }], first_id: 'llama', last_id: 'auto', has_more: true }, [brand], 'victalejo-v1');
    expect(listed).toEqual({ data: [{ id: 'vic-pro', type: 'model' }], first_id: 'vic-pro', last_id: 'vic-pro', has_more: false });
  });
});
