import { describe, expect, it } from 'vitest';
import {
  clampHistoryLimit,
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  outcomeMessage,
  parseBefore,
  visibleModel,
} from '../../services/client-request-history.js';

const brand = new Map([['victalejo-v1', 'victalejo-v1'], ['victalejo-v1-rapido', 'victalejo-v1-rapido']]);

describe('visibleModel', () => {
  it('shows a brand model the caller asked for, in its own spelling', () => {
    expect(visibleModel('VICTALEJO-V1-RAPIDO', brand, 'victalejo-v1')).toBe('victalejo-v1-rapido');
  });

  it('shows the public name for auto, catalog ids and pre-column rows in brand mode', () => {
    expect(visibleModel('auto', brand, 'victalejo-v1')).toBe('victalejo-v1');
    expect(visibleModel('llama-3.3-70b-versatile', brand, 'victalejo-v1')).toBe('victalejo-v1');
    expect(visibleModel(null, brand, 'victalejo-v1')).toBe('victalejo-v1');
  });

  it('shows what the caller asked for outside brand mode', () => {
    expect(visibleModel('gpt-4o', null, '')).toBe('gpt-4o');
    expect(visibleModel(null, null, '')).toBe('auto');
  });
});

describe('outcomeMessage', () => {
  it('is null on success and never echoes the upstream text', () => {
    expect(outcomeMessage('success', null)).toBeNull();
    const msg = outcomeMessage('error', 'Groq: model llama-3.3-70b-versatile failed with 500');
    expect(msg).not.toMatch(/groq|llama/i);
  });

  it('classifies busy, timeout and canceled outcomes', () => {
    expect(outcomeMessage('error', 'HTTP 429 Too Many Requests')).toMatch(/ocupado/);
    expect(outcomeMessage('error', 'upstream timed out')).toMatch(/tardó/);
    expect(outcomeMessage('canceled', null)).toMatch(/cancel/);
  });
});

describe('query parsing', () => {
  it('clamps the page size', () => {
    expect(clampHistoryLimit(undefined)).toBe(HISTORY_DEFAULT_LIMIT);
    expect(clampHistoryLimit('0')).toBe(HISTORY_DEFAULT_LIMIT);
    expect(clampHistoryLimit('abc')).toBe(HISTORY_DEFAULT_LIMIT);
    expect(clampHistoryLimit('10')).toBe(10);
    expect(clampHistoryLimit('100000')).toBe(HISTORY_MAX_LIMIT);
  });

  it('accepts only a positive integer cursor', () => {
    expect(parseBefore('42')).toBe(42);
    expect(parseBefore('0')).toBeNull();
    expect(parseBefore('-1')).toBeNull();
    expect(parseBefore('1 OR 1=1')).toBeNull();
    expect(parseBefore(['1'])).toBeNull();
  });
});
