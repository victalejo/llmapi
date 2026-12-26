import type { Request, Response } from 'express';
import type { PortalCaller } from '../lib/portal-auth.js';
import { getBrandModels } from '../lib/brand-models.js';
import { isModelAllowed } from '../services/client-key-limits.js';

// Shared bits of the /chat/api routers (routes/chat.ts, chat-projects.ts, chat-tasks.ts).

/** Who is calling, set by the auth middleware in routes/chat.ts. */
export interface ChatCaller {
  /** Owner id of the caller's data: client_profiles.id, or 0 for the unified key. */
  owner: number;
  token: string;
  caller: PortalCaller;
}

export function callerOf(res: Response): ChatCaller {
  return res.locals.chatCaller as ChatCaller;
}

export function badRequest(res: Response, message: string): void {
  res.status(400).json({ error: { message, type: 'invalid_request_error' } });
}

export function conflict(res: Response, message: string): void {
  res.status(409).json({ error: { message, type: 'conflict_error' } });
}

export function notFound(res: Response, what = 'Conversation'): void {
  res.status(404).json({ error: { message: `${what} not found`, type: 'not_found_error' } });
}

/** A positive integer route parameter, or null. */
export function idParam(req: Request, name = 'id'): number | null {
  const id = Number(req.params[name]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export interface ChatModel {
  id: string;
  description: string;
  persona: boolean;
}

/** The models the caller may pick: the brand models its key allows. */
export function modelsFor(caller: PortalCaller): ChatModel[] {
  const brands = getBrandModels();
  if (brands.length === 0) return [{ id: 'auto', description: '', persona: false }];
  const allowed = caller.kind === 'client' ? brands.filter(m => isModelAllowed(caller.limits, m.id)) : brands;
  return allowed.map(m => ({ id: m.id, description: m.description, persona: Boolean(m.systemPrompt) }));
}

/** Whether the caller may pick this model. Without brand models the gateway decides. */
export function modelAllowed(caller: PortalCaller, model: string | null | undefined): boolean {
  if (model === undefined || model === null || getBrandModels().length === 0) return true;
  const wanted = model.trim().toLowerCase();
  return modelsFor(caller).some(m => m.id.toLowerCase() === wanted);
}
