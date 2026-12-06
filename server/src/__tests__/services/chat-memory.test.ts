import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb, initDb } from '../../db/index.js';
import {
  addMemory,
  clearMemories,
  deleteMemory,
  listMemories,
  MAX_MEMORIES_PER_KEY,
  MAX_MEMORY_LENGTH,
  memoryPrompt,
} from '../../services/chat-memory.js';

beforeAll(() => { initDb(':memory:'); });
beforeEach(() => { getDb().prepare('DELETE FROM chat_memories').run(); });

describe('chat memory', () => {
  it('adds, lists per owner and deletes', () => {
    const a = addMemory(1, '  Se llama Ana  ');
    addMemory(2, 'Otro usuario');
    if (!a.ok) throw new Error('not saved');
    expect(a.memory).toMatchObject({ content: 'Se llama Ana' });
    expect(listMemories(1).map(m => m.content)).toEqual(['Se llama Ana']);
    expect(deleteMemory(2, a.memory.id)).toBe(false);
    expect(deleteMemory(1, a.memory.id)).toBe(true);
    expect(listMemories(1)).toEqual([]);
  });

  it('ignores blanks and exact duplicates, caps the length', () => {
    expect(addMemory(1, '   ')).toEqual({ ok: false, reason: 'empty' });
    addMemory(1, 'Vive en Medellín');
    expect(addMemory(1, 'vive en medellín')).toEqual({ ok: false, reason: 'duplicate' });
    const long = addMemory(1, 'x'.repeat(MAX_MEMORY_LENGTH + 50));
    expect(long.ok && long.memory.content).toHaveLength(MAX_MEMORY_LENGTH);
  });

  it('refuses new facts at the cap instead of dropping old ones', () => {
    for (let i = 0; i < MAX_MEMORIES_PER_KEY; i++) addMemory(1, `dato ${i}`);
    expect(addMemory(1, 'el más nuevo')).toEqual({ ok: false, reason: 'full' });
    const all = listMemories(1);
    expect(all).toHaveLength(MAX_MEMORIES_PER_KEY);
    expect(all[0].content).toBe('dato 0');
  });

  it('clears all of an owner', () => {
    addMemory(1, 'uno');
    addMemory(2, 'dos');
    expect(clearMemories(1)).toBe(1);
    expect(listMemories(2)).toHaveLength(1);
  });

  it('renders a system prompt only when there is something to remember', () => {
    expect(memoryPrompt(1)).toBe('');
    addMemory(1, 'Prefiere respuestas cortas');
    expect(memoryPrompt(1)).toMatch(/- Prefiere respuestas cortas/);
  });
});
