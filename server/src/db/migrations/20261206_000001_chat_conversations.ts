// Migration: conversations and messages of the end-user chat (/chat)
// Created: 2026-12-06
//
// DOWN: reversible (DROP TABLE)
//
// The /chat app stores its conversations server side, one owner per gateway
// key: owner_key_id is client_profiles.id for a client key, or 0 for the
// unified key (UNIFIED_API_KEY_ID). No foreign key, because 0 is not a row;
// deleting a client profile deletes its conversations in code
// (services/chat-store.ts, deleteConversationsOf).
//
// Messages are rows, not a JSON blob like playground_conversations, because
// the server writes them itself (the streamed answer lands here, and later
// phases add memory and scheduled runs that read and append them).
// Timestamps are epoch milliseconds.

import type { Db } from '../types.js';

export function up(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_key_id INTEGER NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      model TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_conversations_owner
      ON chat_conversations(owner_key_id, updated_at_ms DESC);
    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      model TEXT,
      is_error INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation
      ON chat_messages(conversation_id, id);
  `);
}

export function down(db: Db): void {
  db.exec(`
    DROP INDEX IF EXISTS idx_chat_messages_conversation;
    DROP TABLE IF EXISTS chat_messages;
    DROP INDEX IF EXISTS idx_chat_conversations_owner;
    DROP TABLE IF EXISTS chat_conversations;
  `);
}
