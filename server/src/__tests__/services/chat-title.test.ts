import { describe, expect, it } from 'vitest';
import { cleanGeneratedTitle } from '../../services/chat-title.js';

describe('cleanGeneratedTitle', () => {
  it('keeps a short title, without quotes or final period', () => {
    expect(cleanGeneratedTitle('"Receta de arepas."')).toBe('Receta de arepas');
    expect(cleanGeneratedTitle('  «Qué es una API»  ')).toBe('Qué es una API');
  });

  it('drops think blocks and markdown markers', () => {
    expect(cleanGeneratedTitle('<think>pienso</think>\n**Título:** Arepas caseras')).toBe('Arepas caseras');
    expect(cleanGeneratedTitle('# Arepas caseras')).toBe('Arepas caseras');
  });

  it('refuses reasoning that leaked instead of a title', () => {
    expect(cleanGeneratedTitle('The user wants a short title (max 6 words) for a conversation starting with "Dame una receta de')).toBeNull();
    expect(cleanGeneratedTitle('Okay, let me think about a good title for this')).toBeNull();
    expect(cleanGeneratedTitle('Thinking Process:')).toBeNull();
    expect(cleanGeneratedTitle('Analysis of the request')).toBeNull();
    expect(cleanGeneratedTitle('Razonamiento:')).toBeNull();
  });

  it('refuses empty or overlong output', () => {
    expect(cleanGeneratedTitle('   ')).toBeNull();
    expect(cleanGeneratedTitle('x'.repeat(90))).toBeNull();
  });
});
