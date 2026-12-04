// Migration: limits per client API key
// Created: 2026-12-04
//
// DOWN: reversible (DROP COLUMN)
//
// A client key (client_profiles row) can carry daily and monthly caps on
// requests and tokens, an expiry, and the list of models it may call. Every
// column defaults to "no limit" (0 / NULL), so existing keys keep working
// exactly as before. Usage is read from api_key_usage_hourly.
//
// Guarded like every other column add: catalog-sync re-runs migrations over a
// live schema, so ALTERs must be idempotent.

import type { Db } from '../types.js';

const COLUMNS: ReadonlyArray<[string, string]> = [
  ['daily_request_cap', 'INTEGER NOT NULL DEFAULT 0'],
  ['daily_token_cap', 'INTEGER NOT NULL DEFAULT 0'],
  ['monthly_request_cap', 'INTEGER NOT NULL DEFAULT 0'],
  ['monthly_token_cap', 'INTEGER NOT NULL DEFAULT 0'],
  ['expires_at', 'TEXT'],
  ['allowed_models', 'TEXT'],
];

function hasColumn(db: Db, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return columns.some(col => col.name === column);
}

export function up(db: Db): void {
  for (const [name, type] of COLUMNS) {
    if (!hasColumn(db, 'client_profiles', name)) {
      db.prepare(`ALTER TABLE client_profiles ADD COLUMN ${name} ${type}`).run();
    }
  }
}

export function down(db: Db): void {
  for (const [name] of COLUMNS) {
    if (hasColumn(db, 'client_profiles', name)) {
      db.prepare(`ALTER TABLE client_profiles DROP COLUMN ${name}`).run();
    }
  }
}
