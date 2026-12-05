// Migration: the model id the caller asked for, and a per-key history index
// Created: 2026-12-05
//
// DOWN: reversible (DROP INDEX, DROP COLUMN)
//
// requests.client_model is the model id exactly as the gateway's caller named
// it (a brand model such as victalejo-v1-rapido, 'auto', or a catalog id),
// recorded before any brand rewrite. requested_model / model_id hold the
// router's view, which in brand mode names the upstream; the client portal's
// request history shows client_model instead so it never reveals the upstream.
// NULL for rows written before this column, and for surfaces with no model
// field.
//
// idx_requests_client_key_id serves that history: newest-first pages of one
// key's rows (WHERE client_api_key_id = ? AND id < ? ORDER BY id DESC).
//
// Guarded like every other column add: catalog-sync re-runs migrations over a
// live schema, so ALTERs must be idempotent.

import type { Db } from '../types.js';

function hasColumn(db: Db, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return columns.some(col => col.name === column);
}

export function up(db: Db): void {
  if (!hasColumn(db, 'requests', 'client_model')) {
    db.prepare('ALTER TABLE requests ADD COLUMN client_model TEXT').run();
  }
  db.prepare('CREATE INDEX IF NOT EXISTS idx_requests_client_key_id ON requests(client_api_key_id, id)').run();
}

export function down(db: Db): void {
  db.prepare('DROP INDEX IF EXISTS idx_requests_client_key_id').run();
  if (hasColumn(db, 'requests', 'client_model')) {
    db.prepare('ALTER TABLE requests DROP COLUMN client_model').run();
  }
}
