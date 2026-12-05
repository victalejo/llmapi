import { Router, type Request, type Response } from 'express';
import { getDb, getUnifiedApiKey } from '../db/index.js';
import { hasClientKeyPrefix } from '../lib/api-key-prefix.js';
import { getBrandModels, type BrandModel } from '../lib/brand-models.js';
import { decrypt, encrypt, maskKey } from '../lib/crypto.js';
import { getPortalSettings } from '../lib/portal-settings.js';
import {
  hashClientProfileKey,
  mintClientProfileKey,
  timingSafeStringEqual,
  UNIFIED_API_KEY_ID,
} from '../lib/system-prompt.js';
import {
  getClientKeyUsage,
  getDailyUsageSeries,
  isExpired,
  isModelAllowed,
  limitsFromRow,
  NO_LIMITS,
  type ClientKeyLimits,
} from '../services/client-key-limits.js';
import {
  clampHistoryLimit,
  getClientRequestHistory,
  parseBefore,
} from '../services/client-request-history.js';
import { renderPortalPage, PORTAL_JS, PORTAL_JS_VERSION } from '../portal/portal-page.js';

// Public portal, mounted at /portal:
//   GET  /portal            — landing page (models, quick start, plans) plus a
//                             "my account" area that runs in the browser
//   GET  /portal/portal.js  — that area's script (same-origin, so the CSP allows it)
//   GET  /portal/api/me     — the caller's own key: limits, usage, models
//   GET  /portal/api/requests — the caller's own request history, newest
//                             first (?limit=1..100, ?before=<id> for older)
//   POST /portal/api/rotate — replace the caller's client key; the new key is
//                             returned once and the old one stops working
//
// The API authenticates with the API key itself (Bearer), never with a
// dashboard session, and only ever describes that key. app.ts puts the proxy
// rate limiter in front of /portal/api.

export const portalRouter = Router();

const SERIES_DAYS = 30;

interface ClientRow {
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

type PortalCaller =
  | { kind: 'unified' }
  | { kind: 'client'; row: ClientRow; limits: ClientKeyLimits };

function bearer(req: Request): string | undefined {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '').trim();
  return token || undefined;
}

function identify(token: string | undefined): PortalCaller | null {
  if (!token) return null;
  if (timingSafeStringEqual(token, getUnifiedApiKey())) return { kind: 'unified' };
  if (!hasClientKeyPrefix(token)) return null;
  const row = getDb().prepare('SELECT * FROM client_profiles WHERE token_hash = ?')
    .get(hashClientProfileKey(token)) as ClientRow | undefined;
  if (!row || !row.enabled) return null;
  return { kind: 'client', row, limits: limitsFromRow(row) };
}

function unauthorized(res: Response): void {
  res.status(401).json({ error: { message: 'Invalid API key', type: 'authentication_error' } });
}

function publicModels(models: BrandModel[]): Array<{ id: string; description: string }> {
  return models.map(m => ({ id: m.id, description: m.description }));
}

function maskedKeyOf(row: ClientRow): string {
  try {
    return maskKey(decrypt(row.encrypted_key, row.iv, row.auth_tag));
  } catch {
    return '****';
  }
}

portalRouter.get('/', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.type('html').send(renderPortalPage(getPortalSettings(), publicModels(getBrandModels())));
});

portalRouter.get('/portal.js', (req: Request, res: Response) => {
  // The page asks for ?v=<content hash>: that exact URL never changes content,
  // so it may be cached for good. Any other URL is revalidated every time.
  const pinned = req.query.v === PORTAL_JS_VERSION;
  res.setHeader('Cache-Control', pinned ? 'public, max-age=31536000, immutable' : 'no-cache');
  res.type('application/javascript').send(PORTAL_JS);
});

portalRouter.get('/api/me', (req: Request, res: Response) => {
  const caller = identify(bearer(req));
  if (!caller) return unauthorized(res);
  res.setHeader('Cache-Control', 'no-store');

  if (caller.kind === 'unified') {
    res.json({
      kind: 'unified',
      name: 'Main key',
      maskedKey: maskKey(getUnifiedApiKey()),
      expired: false,
      limits: NO_LIMITS,
      usage: getClientKeyUsage(UNIFIED_API_KEY_ID),
      series: getDailyUsageSeries(UNIFIED_API_KEY_ID, SERIES_DAYS),
      models: publicModels(getBrandModels()),
      canRotate: false,
    });
    return;
  }

  const { row, limits } = caller;
  res.json({
    kind: 'client',
    name: row.name,
    maskedKey: maskedKeyOf(row),
    expired: isExpired(limits),
    limits,
    usage: getClientKeyUsage(row.id),
    series: getDailyUsageSeries(row.id, SERIES_DAYS),
    models: publicModels(getBrandModels().filter(m => isModelAllowed(limits, m.id))),
    canRotate: !isExpired(limits),
  });
});

portalRouter.get('/api/requests', (req: Request, res: Response) => {
  const caller = identify(bearer(req));
  if (!caller) return unauthorized(res);
  const apiKeyId = caller.kind === 'unified' ? UNIFIED_API_KEY_ID : caller.row.id;
  res.setHeader('Cache-Control', 'no-store');
  res.json(getClientRequestHistory(apiKeyId, clampHistoryLimit(req.query.limit), parseBefore(req.query.before)));
});

portalRouter.post('/api/rotate', (req: Request, res: Response) => {
  const caller = identify(bearer(req));
  if (!caller) return unauthorized(res);
  if (caller.kind !== 'client') {
    res.status(403).json({ error: { message: 'The main key is managed from the dashboard.', type: 'permission_error' } });
    return;
  }
  if (isExpired(caller.limits)) {
    res.status(401).json({ error: { message: 'This API key has expired.', type: 'authentication_error', code: 'key_expired' } });
    return;
  }
  const key = mintClientProfileKey();
  const { encrypted, iv, authTag } = encrypt(key);
  getDb().prepare(`
    UPDATE client_profiles
    SET token_hash = ?, encrypted_key = ?, iv = ?, auth_tag = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(hashClientProfileKey(key), encrypted, iv, authTag, caller.row.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ key, maskedKey: maskKey(key) });
});
