import { getDb } from '../db/index.js';

// What the /chat assistant remembers about each user (gateway key): short
// facts saved with the save_memory tool, shown in every conversation of that
// key, and visible and deletable by the user.

export const MAX_MEMORY_LENGTH = 300;
/** 50 × 300 characters keeps the memory prompt under ~4k tokens. */
export const MAX_MEMORIES_PER_KEY = 50;

export interface Memory {
  id: number;
  content: string;
  createdAt: number;
}

interface MemoryRow {
  id: number;
  content: string;
  created_at_ms: number;
}

const toMemory = (row: MemoryRow): Memory => ({ id: row.id, content: row.content, createdAt: row.created_at_ms });

export function listMemories(owner: number): Memory[] {
  const rows = getDb().prepare(
    'SELECT id, content, created_at_ms FROM chat_memories WHERE owner_key_id = ? ORDER BY id',
  ).all(owner) as MemoryRow[];
  return rows.map(toMemory);
}

export type AddMemoryResult =
  | { ok: true; memory: Memory }
  | { ok: false; reason: 'empty' | 'duplicate' | 'full' };

/**
 * Saves a fact. Refuses a blank one, one already remembered (same text,
 * ignoring case), and any once the owner is at the cap: old facts are never
 * dropped to make room, so a flood of saves cannot erase what the user told.
 */
export function addMemory(owner: number, content: string, now = Date.now()): AddMemoryResult {
  const text = content.replace(/\s+/g, ' ').trim().slice(0, MAX_MEMORY_LENGTH);
  if (!text) return { ok: false, reason: 'empty' };
  const db = getDb();
  const duplicate = db.prepare(
    'SELECT 1 FROM chat_memories WHERE owner_key_id = ? AND LOWER(content) = LOWER(?)',
  ).get(owner, text);
  if (duplicate) return { ok: false, reason: 'duplicate' };
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM chat_memories WHERE owner_key_id = ?').get(owner) as { n: number };
  if (n >= MAX_MEMORIES_PER_KEY) return { ok: false, reason: 'full' };
  const result = db.prepare(
    'INSERT INTO chat_memories (owner_key_id, content, created_at_ms) VALUES (?, ?, ?)',
  ).run(owner, text, now);
  return { ok: true, memory: { id: Number(result.lastInsertRowid), content: text, createdAt: now } };
}

export function deleteMemory(owner: number, id: number): boolean {
  return getDb().prepare('DELETE FROM chat_memories WHERE id = ? AND owner_key_id = ?').run(id, owner).changes > 0;
}

export function clearMemories(owner: number): number {
  return getDb().prepare('DELETE FROM chat_memories WHERE owner_key_id = ?').run(owner).changes;
}

/** The system message that hands the memories to the model, or '' for none. */
export function memoryPrompt(owner: number): string {
  const memories = listMemories(owner);
  if (memories.length === 0) return '';
  return [
    'Datos que recuerdas de este usuario (de conversaciones anteriores). Úsalos cuando vengan al caso, sin repetirlos porque sí:',
    ...memories.map(m => `- ${m.content}`),
  ].join('\n');
}
