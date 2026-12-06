// Migration: per-key memory of the /chat assistant, and message metadata
// Created: 2026-12-07
//
// DOWN: reversible (DROP TABLE, DROP COLUMN)
//
// chat_memories holds facts the assistant saved about its user (save_memory
// tool), injected into every conversation of that key. owner_key_id follows
// chat_conversations: client_profiles.id, or 0 for the unified key; deleted
// in code with the client profile.
//
// chat_messages.meta_json records what an answer used: the tools it called
// and the web sources it read, so a reloaded conversation shows them.

import type { Db } from '../types.js';

function hasColumn(db: Db, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return columns.some(col => col.name === column);
}

export function up(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_key_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_memories_owner ON chat_memories(owner_key_id, id);
  `);
  if (!hasColumn(db, 'chat_messages', 'meta_json')) {
    db.prepare('ALTER TABLE chat_messages ADD COLUMN meta_json TEXT').run();
  }
}

export function down(db: Db): void {
  if (hasColumn(db, 'chat_messages', 'meta_json')) {
    db.prepare('ALTER TABLE chat_messages DROP COLUMN meta_json').run();
  }
  db.exec(`
    DROP INDEX IF EXISTS idx_chat_memories_owner;
    DROP TABLE IF EXISTS chat_memories;
  `);
}
