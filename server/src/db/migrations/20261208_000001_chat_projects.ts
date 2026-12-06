// Migration: /chat projects with documents ("ask my documents")
// Created: 2026-12-08
//
// DOWN: reversible (DROP TABLE, DROP COLUMN)
//
// A project belongs to a key (owner_key_id as in chat_conversations: the
// client_profiles.id, or 0 for the unified key). It carries its own
// instructions and documents; its conversations point at it through
// chat_conversations.project_id. Deleting a project detaches its
// conversations (project_id set to NULL in code) and cascades to documents
// and chunks.
//
// chat_chunks holds each document in pieces with the piece's embedding as a
// Float32 BLOB (NULL until indexed), tagged with the embedding family so a
// query is embedded with the same one.

import type { Db } from '../types.js';

function hasColumn(db: Db, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return columns.some(col => col.name === column);
}

export function up(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_key_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_projects_owner ON chat_projects(owner_key_id, updated_at_ms);

    CREATE TABLE IF NOT EXISTS chat_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES chat_projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      chars INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('indexing', 'ready', 'failed')),
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_documents_project ON chat_documents(project_id, id);

    CREATE TABLE IF NOT EXISTS chat_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL REFERENCES chat_documents(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL,
      ord INTEGER NOT NULL,
      content TEXT NOT NULL,
      embedding BLOB,
      embed_family TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_chat_chunks_document ON chat_chunks(document_id, ord);
    CREATE INDEX IF NOT EXISTS idx_chat_chunks_project ON chat_chunks(project_id);
  `);
  if (!hasColumn(db, 'chat_conversations', 'project_id')) {
    db.prepare('ALTER TABLE chat_conversations ADD COLUMN project_id INTEGER').run();
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_chat_conversations_project ON chat_conversations(project_id)');
}

export function down(db: Db): void {
  db.exec('DROP INDEX IF EXISTS idx_chat_conversations_project');
  if (hasColumn(db, 'chat_conversations', 'project_id')) {
    db.prepare('ALTER TABLE chat_conversations DROP COLUMN project_id').run();
  }
  db.exec(`
    DROP INDEX IF EXISTS idx_chat_chunks_project;
    DROP INDEX IF EXISTS idx_chat_chunks_document;
    DROP TABLE IF EXISTS chat_chunks;
    DROP INDEX IF EXISTS idx_chat_documents_project;
    DROP TABLE IF EXISTS chat_documents;
    DROP INDEX IF EXISTS idx_chat_projects_owner;
    DROP TABLE IF EXISTS chat_projects;
  `);
}
