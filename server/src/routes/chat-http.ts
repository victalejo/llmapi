import type { Request, Response } from 'express';
import type { PortalCaller } from '../lib/portal-auth.js';

// Shared bits of the /chat/api routers (routes/chat.ts, chat-projects.ts).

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
