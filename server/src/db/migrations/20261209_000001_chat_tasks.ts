// Migration: scheduled tasks of the /chat assistant
// Created: 2026-12-09
//
// DOWN: reversible (DROP TABLE)
//
// A task belongs to a key (owner_key_id as in chat_conversations: the
// client_profiles.id, or 0 for the unified key). On its schedule the server
// answers the task's prompt in a new conversation of that key and, when the
// task has a webhook, POSTs the answer there signed with the task's secret.
//
// schedule_json is { kind: 'once', date, time } or { kind: 'weekly', days,
// time }, read in the task's IANA time zone; next_run_at_ms is when it runs
// next (NULL once it has nothing left to run). The webhook secret is stored
// encrypted like the client keys (lib/crypto.ts), so a key rotation
// re-encrypts it (scripts/rotate-encryption-key.ts). Deleting a client key
// deletes its tasks in code (services/chat-tasks.ts, deleteTasksOf).

import type { Db } from '../types.js';

export function up(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_key_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      model TEXT,
      schedule_json TEXT NOT NULL,
      timezone TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      webhook_url TEXT,
      webhook_secret_enc TEXT,
      webhook_secret_iv TEXT,
      webhook_secret_tag TEXT,
      next_run_at_ms INTEGER,
      last_run_at_ms INTEGER,
      last_status TEXT CHECK (last_status IN ('ok', 'failed')),
      last_error TEXT,
      last_conversation_id INTEGER,
      last_webhook_status TEXT CHECK (last_webhook_status IN ('ok', 'failed')),
      last_webhook_error TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_tasks_owner ON chat_tasks(owner_key_id, id);
    CREATE INDEX IF NOT EXISTS idx_chat_tasks_due ON chat_tasks(enabled, next_run_at_ms);
  `);
}

export function down(db: Db): void {
  db.exec(`
    DROP INDEX IF EXISTS idx_chat_tasks_due;
    DROP INDEX IF EXISTS idx_chat_tasks_owner;
    DROP TABLE IF EXISTS chat_tasks;
  `);
}
