import { describe, expect, it } from 'vitest';
import { chunkText, CHUNK_CHARS } from '../../services/chat-chunker.js';

describe('chunkText', () => {
  it('keeps a short document whole and drops an empty one', () => {
    expect(chunkText('  Hola mundo.  ')).toEqual(['Hola mundo.']);
    expect(chunkText('\n\n  ')).toEqual([]);
  });

  it('cuts long text at paragraph ends, within the size', () => {
    const para = (n: number) => `Párrafo ${n}. ${'palabra '.repeat(60).trim()}.`;
    const text = Array.from({ length: 10 }, (_, i) => para(i)).join('\n\n');
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(CHUNK_CHARS);
    expect(chunks[0].startsWith('Párrafo 0.')).toBe(true);
    // Every paragraph start appears in some chunk.
    for (let i = 0; i < 10; i++) expect(chunks.some(c => c.includes(`Párrafo ${i}.`))).toBe(true);
  });

  it('overlaps consecutive chunks', () => {
    const words = Array.from({ length: 800 }, (_, i) => `w${i}`).join(' ');
    const chunks = chunkText(words, 500, 100);
    const lastWordOfFirst = chunks[0].split(' ').at(-1)!;
    expect(chunks[1]).toContain(lastWordOfFirst);
  });

  it('terminates on text without any break', () => {
    const chunks = chunkText('x'.repeat(5000), 1000, 200);
    expect(chunks.join('').length).toBeGreaterThanOrEqual(5000);
    expect(chunks.every(c => c.length <= 1000)).toBe(true);
  });
});
