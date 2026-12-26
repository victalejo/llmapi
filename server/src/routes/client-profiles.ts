import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { deleteConversationsOf } from '../services/chat-store.js';
import { clearMemories } from '../services/chat-memory.js';
import { deleteProjectsOf } from '../services/chat-projects.js';
import { deleteTasksOf } from '../services/chat-tasks.js';
import { getDb } from '../db/index.js';
import { encrypt, decrypt, maskKey } from '../lib/crypto.js';
import { mintClientProfileKey, hashClientProfileKey } from '../lib/system-prompt.js';
import {
  getClientKeyUsage,
  isExpired,
  limitsFromRow,
  MAX_ALLOWED_MODELS,
  MAX_MODEL_ID_LENGTH,
} from '../services/client-key-limits.js';

// Client-profile CRUD (#411), mounted under /api/client-profiles behind the
// dashboard session gate like every other admin route. The full `sk-cp-...`
// key is returned exactly once — from create and rotate; the list endpoint
// only ever shows the masked form (rendered from the encrypted copy, since
// the auth path stores nothing but a hash).

export const clientProfilesRouter = Router();

const MAX_NAME_LEN = 100;
// Generous ceiling — a system prompt is configuration, not a document.
const MAX_PROMPT_LEN = 32_000;

// Caps: 0 = unlimited. A billion is far above any real monthly budget and
// keeps the value an exact SQLite integer.
const cap = z.number().int().min(0).max(1_000_000_000);

// Limits a client key can carry (services/client-key-limits.ts). Absent on
// update = unchanged; expiresAt null = never expires; allowedModels [] = any.
const limitsSchema = z.object({
  dailyRequestCap: cap.optional(),
  dailyTokenCap: cap.optional(),
  monthlyRequestCap: cap.optional(),
  monthlyTokenCap: cap.optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  allowedModels: z.array(z.string().trim().min(1).max(MAX_MODEL_ID_LENGTH)).max(MAX_ALLOWED_MODELS).optional(),
});

const createSchema = z.object({
  name: z.string().trim().min(1).max(MAX_NAME_LEN),
  systemPrompt: z.string().max(MAX_PROMPT_LEN).nullish(),
}).merge(limitsSchema);

const updateSchema = z.object({
  name: z.string().trim().min(1).max(MAX_NAME_LEN).optional(),
  // null clears the prompt (the profile key then authenticates without
  // injecting anything); absent leaves it untouched.
  systemPrompt: z.string().max(MAX_PROMPT_LEN).nullable().optional(),
  enabled: z.boolean().optional(),
}).merge(limitsSchema);

type LimitsInput = z.infer<typeof limitsSchema>;

interface ProfileRow {
  id: number;
  name: string;
  encrypted_key: string;
  iv: string;
  auth_tag: string;
  system_prompt: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
  daily_request_cap: number | null;
  daily_token_cap: number | null;
  monthly_request_cap: number | null;
  monthly_token_cap: number | null;
  expires_at: string | null;
  allowed_models: string | null;
}

function maskedKeyFor(row: Pick<ProfileRow, 'encrypted_key' | 'iv' | 'auth_tag'>): string {
  try {
    return maskKey(decrypt(row.encrypted_key, row.iv, row.auth_tag));
  } catch {
    return '[decrypt failed]';
  }
}

function toJson(row: ProfileRow) {
  const limits = limitsFromRow(row);
  return {
    id: row.id,
    name: row.name,
    maskedKey: maskedKeyFor(row),
    systemPrompt: row.system_prompt,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    limits,
    expired: isExpired(limits),
    usage: getClientKeyUsage(row.id),
  };
}

/** Write the limit fields present in `input`; absent fields keep their value. */
function applyLimits(id: number, input: LimitsInput): void {
  const columns: Array<[string, unknown]> = [];
  if (input.dailyRequestCap !== undefined) columns.push(['daily_request_cap', input.dailyRequestCap]);
  if (input.dailyTokenCap !== undefined) columns.push(['daily_token_cap', input.dailyTokenCap]);
  if (input.monthlyRequestCap !== undefined) columns.push(['monthly_request_cap', input.monthlyRequestCap]);
  if (input.monthlyTokenCap !== undefined) columns.push(['monthly_token_cap', input.monthlyTokenCap]);
  if (input.expiresAt !== undefined) columns.push(['expires_at', input.expiresAt === null ? null : new Date(input.expiresAt).toISOString()]);
  if (input.allowedModels !== undefined) {
    const unique = [...new Set(input.allowedModels.map(m => m.trim()))];
    columns.push(['allowed_models', unique.length ? JSON.stringify(unique) : null]);
  }
  if (columns.length === 0) return;
  // Column names come from the fixed list above, never from the request.
  const sets = columns.map(([name]) => `${name} = ?`).join(', ');
  getDb().prepare(`UPDATE client_profiles SET ${sets} WHERE id = ?`).run(...columns.map(([, v]) => v), id);
}

function getProfile(id: number): ProfileRow | undefined {
  return getDb().prepare('SELECT * FROM client_profiles WHERE id = ?').get(id) as ProfileRow | undefined;
}

function parseId(req: Request, res: Response): number | null {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: { message: 'Invalid profile id' } });
    return null;
  }
  return id;
}

function notFound(res: Response): void {
  res.status(404).json({ error: { message: 'Client profile not found' } });
}

clientProfilesRouter.get('/', (_req: Request, res: Response) => {
  const rows = getDb().prepare('SELECT * FROM client_profiles ORDER BY id').all() as ProfileRow[];
  res.json(rows.map(toJson));
});

clientProfilesRouter.post('/', (req: Request, res: Response) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.issues.some(i => i.path[0] === 'name') ? 'A profile name is required' : 'Invalid limits' } });
    return;
  }
  const key = mintClientProfileKey();
  const { encrypted, iv, authTag } = encrypt(key);
  const prompt = parsed.data.systemPrompt?.trim() || null;
  const info = getDb().prepare(`
    INSERT INTO client_profiles (name, token_hash, encrypted_key, iv, auth_tag, system_prompt)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(parsed.data.name, hashClientProfileKey(key), encrypted, iv, authTag, prompt);
  applyLimits(Number(info.lastInsertRowid), parsed.data);
  const row = getProfile(Number(info.lastInsertRowid))!;
  // The only time the full key leaves the server (besides rotate).
  res.status(201).json({ ...toJson(row), key });
});

clientProfilesRouter.patch('/:id', (req: Request, res: Response) => {
  const id = parseId(req, res);
  if (id === null) return;
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: 'Invalid profile update' } });
    return;
  }
  const row = getProfile(id);
  if (!row) return notFound(res);

  const { name, systemPrompt, enabled } = parsed.data;
  const nextPrompt = systemPrompt === undefined
    ? row.system_prompt
    : (systemPrompt?.trim() || null);
  getDb().prepare(`
    UPDATE client_profiles
    SET name = ?, system_prompt = ?, enabled = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    name ?? row.name,
    nextPrompt,
    enabled === undefined ? row.enabled : (enabled ? 1 : 0),
    id,
  );
  applyLimits(id, parsed.data);
  res.json(toJson(getProfile(id)!));
});

clientProfilesRouter.post('/:id/rotate', (req: Request, res: Response) => {
  const id = parseId(req, res);
  if (id === null) return;
  const row = getProfile(id);
  if (!row) return notFound(res);

  const key = mintClientProfileKey();
  const { encrypted, iv, authTag } = encrypt(key);
  getDb().prepare(`
    UPDATE client_profiles
    SET token_hash = ?, encrypted_key = ?, iv = ?, auth_tag = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(hashClientProfileKey(key), encrypted, iv, authTag, id);
  res.json({ ...toJson(getProfile(id)!), key });
});

clientProfilesRouter.delete('/:id', (req: Request, res: Response) => {
  const id = parseId(req, res);
  if (id === null) return;
  const info = getDb().prepare('DELETE FROM client_profiles WHERE id = ?').run(id);
  if (info.changes === 0) return notFound(res);
  deleteConversationsOf(id);
  clearMemories(id);
  deleteProjectsOf(id);
  deleteTasksOf(id);
  res.json({ success: true });
});
