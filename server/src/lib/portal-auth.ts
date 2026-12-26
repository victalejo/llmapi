import type { Request } from 'express';
import { getDb, getUnifiedApiKey } from '../db/index.js';
import { hasClientKeyPrefix } from './api-key-prefix.js';
import { hashClientProfileKey, timingSafeStringEqual, UNIFIED_API_KEY_ID } from './system-prompt.js';
import { limitsFromRow, type ClientKeyLimits } from '../services/client-key-limits.js';
import { decrypt } from './crypto.js';

// Who is calling the end-user surfaces (/portal/api, /chat/api). They
// authenticate with the gateway API key itself (Bearer), never with a
// dashboard session: the unified key, or an enabled client key.

export interface ClientRow {
  id: number;
  name: string;
  enabled: number;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
  daily_request_cap: number | null;
  daily_token_cap: number | null;
  monthly_request_cap: number | null;
  monthly_token_cap: number | null;
  expires_at: string | null;
  allowed_models: string | null;
}

export type PortalCaller =
  | { kind: 'unified' }
  | { kind: 'client'; row: ClientRow; limits: ClientKeyLimits };

export function bearer(req: Request): string | undefined {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '').trim();
  return token || undefined;
}

export function identifyPortalCaller(token: string | undefined): PortalCaller | null {
  if (!token) return null;
  if (timingSafeStringEqual(token, getUnifiedApiKey())) return { kind: 'unified' };
  if (!hasClientKeyPrefix(token)) return null;
  const row = getDb().prepare('SELECT * FROM client_profiles WHERE token_hash = ?')
    .get(hashClientProfileKey(token)) as ClientRow | undefined;
  if (!row || !row.enabled) return null;
  return { kind: 'client', row, limits: limitsFromRow(row) };
}

/**
 * The key an owner of /chat data signs in with (owner as in chat_conversations:
 * client_profiles.id, or 0 for the unified key), for work done on its behalf
 * while nobody is signed in (scheduled tasks). Null when the client key was
 * deleted or disabled.
 */
export function tokenOfOwner(owner: number): string | null {
  if (owner === UNIFIED_API_KEY_ID) return getUnifiedApiKey() || null;
  const row = getDb().prepare('SELECT enabled, encrypted_key, iv, auth_tag FROM client_profiles WHERE id = ?')
    .get(owner) as Pick<ClientRow, 'enabled' | 'encrypted_key' | 'iv' | 'auth_tag'> | undefined;
  if (!row || !row.enabled) return null;
  try {
    return decrypt(row.encrypted_key, row.iv, row.auth_tag);
  } catch {
    return null;
  }
}
