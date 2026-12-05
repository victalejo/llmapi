import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { getBrandModels } from '../lib/brand-models.js';
import { productName } from '../lib/product-name.js';
import { bearer, identifyPortalCaller, type PortalCaller } from '../lib/portal-auth.js';
import { UNIFIED_API_KEY_ID } from '../lib/system-prompt.js';
import { isModelAllowed } from '../services/client-key-limits.js';
import {
  appendMessage,
  createConversation,
  deleteConversation,
  dropTrailingAssistant,
  getConversation,
  historyForModel,
  listConversations,
  MAX_MODEL_LENGTH,
  MAX_TITLE_LENGTH,
  updateConversation,
  type Conversation,
} from '../services/chat-store.js';
import { relayChat } from '../services/chat-relay.js';

// End-user chat API, mounted at /chat/api (the /chat page is the SPA):
//   GET    /me                              — who is calling and the models it may use
//   GET    /conversations                   — the caller's conversations, newest first
//   POST   /conversations                   — new conversation { title?, model? }
//   GET    /conversations/:id               — one conversation with its messages
//   PATCH  /conversations/:id               — rename / change model
//   DELETE /conversations/:id
//   POST   /conversations/:id/messages      — { content, model? }: stores the
//                                              message and streams the answer (SSE)
//   POST   /conversations/:id/regenerate    — drops the last answer and streams a new one
//
// Authenticates with the gateway API key itself, like /portal/api. Answers go
// through this server's own /v1 surface (services/chat-relay.ts), so the
// key's caps, allowed models, personas and request log all apply.
//
// SSE events: `delta` { text }, then `done` { message, conversation } or
// `error` { message, conversation }, then `title` { title } when the first
// exchange named the conversation.

export const chatRouter = Router();

export const MAX_MESSAGE_LENGTH = 100_000;
const TITLE_MAX_TOKENS = 24;
const FALLBACK_TITLE_LENGTH = 60;
const TITLE_PROMPT = 'Escribe un título breve (máximo 6 palabras) para una conversación que empieza con el mensaje de abajo. Responde solo con el título, sin comillas ni punto final.';

interface ChatCaller {
  owner: number;
  token: string;
  caller: PortalCaller;
}

const createSchema = z.object({
  title: z.string().max(MAX_TITLE_LENGTH).optional(),
  model: z.string().max(MAX_MODEL_LENGTH).nullable().optional(),
}).strict();

const updateSchema = createSchema;

const messageSchema = z.object({
  content: z.string().max(MAX_MESSAGE_LENGTH).refine(s => s.trim().length > 0, 'content is empty'),
  model: z.string().max(MAX_MODEL_LENGTH).nullable().optional(),
}).strict();

function badRequest(res: Response, message: string): void {
  res.status(400).json({ error: { message, type: 'invalid_request_error' } });
}

function notFound(res: Response): void {
  res.status(404).json({ error: { message: 'Conversation not found', type: 'not_found_error' } });
}

function callerOf(res: Response): ChatCaller {
  return res.locals.chatCaller as ChatCaller;
}

chatRouter.use((req: Request, res: Response, next: NextFunction) => {
  const token = bearer(req);
  const caller = identifyPortalCaller(token);
  if (!caller || !token) {
    res.status(401).json({ error: { message: 'Invalid API key', type: 'authentication_error' } });
    return;
  }
  res.locals.chatCaller = {
    owner: caller.kind === 'unified' ? UNIFIED_API_KEY_ID : caller.row.id,
    token,
    caller,
  } satisfies ChatCaller;
  res.setHeader('Cache-Control', 'no-store');
  next();
});

function conversationId(req: Request): number | null {
  const id = Number(req.params.id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function loadOwned(req: Request, res: Response): Conversation | null {
  const id = conversationId(req);
  const conv = id === null ? null : getConversation(callerOf(res).owner, id);
  if (!conv) notFound(res);
  return conv;
}

interface ChatModel {
  id: string;
  description: string;
  persona: boolean;
}

function modelsFor(caller: PortalCaller): ChatModel[] {
  const brands = getBrandModels();
  if (brands.length === 0) return [{ id: 'auto', description: '', persona: false }];
  const allowed = caller.kind === 'client' ? brands.filter(m => isModelAllowed(caller.limits, m.id)) : brands;
  return allowed.map(m => ({ id: m.id, description: m.description, persona: Boolean(m.systemPrompt) }));
}

chatRouter.get('/me', (_req: Request, res: Response) => {
  const { caller } = callerOf(res);
  res.json({
    name: caller.kind === 'client' ? caller.row.name : 'Main key',
    brand: productName(),
    models: modelsFor(caller),
  });
});

chatRouter.get('/conversations', (_req: Request, res: Response) => {
  res.json({ conversations: listConversations(callerOf(res).owner) });
});

chatRouter.post('/conversations', (req: Request, res: Response) => {
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues.map(i => i.message).join(', '));
  res.status(201).json(createConversation(callerOf(res).owner, parsed.data));
});

chatRouter.get('/conversations/:id', (req: Request, res: Response) => {
  const conv = loadOwned(req, res);
  if (conv) res.json(conv);
});

chatRouter.patch('/conversations/:id', (req: Request, res: Response) => {
  const parsed = updateSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues.map(i => i.message).join(', '));
  const id = conversationId(req);
  const conv = id === null ? null : updateConversation(callerOf(res).owner, id, parsed.data);
  if (!conv) return notFound(res);
  res.json(conv);
});

chatRouter.delete('/conversations/:id', (req: Request, res: Response) => {
  const id = conversationId(req);
  if (id === null || !deleteConversation(callerOf(res).owner, id)) return notFound(res);
  res.status(204).end();
});

chatRouter.post('/conversations/:id/messages', async (req: Request, res: Response) => {
  const parsed = messageSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues.map(i => i.message).join(', '));
  let conv = loadOwned(req, res);
  if (!conv) return;
  const { owner } = callerOf(res);
  if (parsed.data.model !== undefined && parsed.data.model !== conv.model) {
    conv = updateConversation(owner, conv.id, { model: parsed.data.model })!;
  }
  const content = parsed.data.content.trim();
  const isFirst = conv.messages.length === 0;
  appendMessage(conv.id, { role: 'user', content });
  if (isFirst && conv.title === '') {
    conv = updateConversation(owner, conv.id, { title: fallbackTitle(content) })!;
  }
  await streamAnswer(req, res, conv, isFirst ? content : null);
});

chatRouter.post('/conversations/:id/regenerate', async (req: Request, res: Response) => {
  const conv = loadOwned(req, res);
  if (!conv) return;
  dropTrailingAssistant(conv.id);
  const history = historyForModel(conv.id);
  if (history.length === 0 || history[history.length - 1].role !== 'user') {
    return badRequest(res, 'Nothing to regenerate');
  }
  await streamAnswer(req, res, conv, null);
});

function fallbackTitle(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim();
  return line.length > FALLBACK_TITLE_LENGTH ? `${line.slice(0, FALLBACK_TITLE_LENGTH - 1)}…` : line;
}

function writeEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Streams the model's answer to the conversation's current history, stores it,
 * and (on a first exchange) names the conversation. `firstMessage` is the
 * opening message when this is the first exchange, else null.
 */
async function streamAnswer(req: Request, res: Response, conv: Conversation, firstMessage: string | null): Promise<void> {
  const { owner, token } = callerOf(res);
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const controller = new AbortController();
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });
  const port = req.socket.localPort ?? 0;

  const result = await relayChat({
    port,
    token,
    model: conv.model,
    messages: historyForModel(conv.id),
    signal: controller.signal,
    clientIp: req.ip,
    onDelta: text => writeEvent(res, 'delta', { text }),
  });

  if (result.ok) {
    const message = appendMessage(conv.id, { role: 'assistant', content: result.content, model: conv.model });
    writeEvent(res, 'done', { message, conversation: getConversation(owner, conv.id) });
  } else if (result.aborted) {
    if (result.partial) appendMessage(conv.id, { role: 'assistant', content: result.partial, model: conv.model });
  } else {
    const message = appendMessage(conv.id, { role: 'assistant', content: result.message, model: conv.model, isError: true });
    writeEvent(res, 'error', { message: result.message, stored: message });
  }

  if (result.ok && firstMessage !== null && !controller.signal.aborted) {
    const title = await generateTitle(port, token, conv.model, firstMessage, controller.signal, req.ip);
    if (title) {
      updateConversation(owner, conv.id, { title });
      writeEvent(res, 'title', { title });
    }
  }
  if (!res.writableEnded) res.end();
}

async function generateTitle(
  port: number,
  token: string,
  model: string | null,
  firstMessage: string,
  signal: AbortSignal,
  clientIp: string | undefined,
): Promise<string | null> {
  const result = await relayChat({
    port,
    token,
    model,
    stream: false,
    maxTokens: TITLE_MAX_TOKENS,
    signal,
    clientIp,
    messages: [
      { role: 'system', content: TITLE_PROMPT },
      { role: 'user', content: firstMessage.slice(0, 2000) },
    ],
  });
  if (!result.ok) return null;
  const title = result.content.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^["'«“]+|["'»”.]+$/g, '').trim().split('\n')[0];
  return title ? title.slice(0, MAX_TITLE_LENGTH) : null;
}
