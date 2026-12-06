import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { getBrandModels } from '../lib/brand-models.js';
import { productName } from '../lib/product-name.js';
import { bearer, identifyPortalCaller, type PortalCaller } from '../lib/portal-auth.js';
import { UNIFIED_API_KEY_ID } from '../lib/system-prompt.js';
import { isModelAllowed } from '../services/client-key-limits.js';
import {
  appendMessage,
  countConversations,
  countMessages,
  createConversation,
  deleteConversation,
  getConversation,
  lastUserMessageId,
  listConversations,
  MAX_CONVERSATIONS_PER_KEY,
  MAX_MESSAGES_PER_CONVERSATION,
  MAX_MODEL_LENGTH,
  MAX_TITLE_LENGTH,
  updateConversation,
  type Conversation,
} from '../services/chat-store.js';
import { claimTurn, releaseTurn, runTurn } from './chat-turn.js';
import { badRequest, callerOf, conflict, idParam, notFound, type ChatCaller } from './chat-http.js';
import { chatProjectsRouter } from './chat-projects.js';
import { deliverPythonResult } from '../services/chat-python.js';
import { PYODIDE_BASE } from '../lib/chat-csp.js';
import { getProject } from '../services/chat-projects.js';
import { clearMemories, deleteMemory, listMemories } from '../services/chat-memory.js';
import { searchAvailable } from '../services/search.js';

// End-user chat API, mounted at /chat/api (the /chat page is the SPA):
//   GET    /brand                           — product name (no auth, for the sign-in screen)
//   GET    /me                              — who is calling and the models it may use
//   GET    /conversations                   — the caller's conversations, newest first
//   POST   /conversations                   — new conversation { title?, model?, projectId? }
//   GET    /conversations/:id               — one conversation with its messages
//   PATCH  /conversations/:id               — rename / change model
//   DELETE /conversations/:id
//   POST   /conversations/:id/messages      — { content, model? }: stores the
//                                              message and streams the answer (SSE)
//   POST   /conversations/:id/regenerate    — drops the last answer and streams a new one
//   POST   /conversations/:id/python-result — the browser's output of a run_python call
//                                              (sent as a `python` { runId, code } event)
//   /projects/…                              — projects and their documents (routes/chat-projects.ts)
//   GET/DELETE /memories[/:id]               — what the assistant remembers about the caller
//
// Authenticates with the gateway API key itself, like /portal/api. Answers go
// through this server's own /v1 surface (services/chat-relay.ts), so the
// key's caps, allowed models, personas and request log all apply.
//
// SSE events: `delta` { text }, then `done` { message } or `error` { message },
// then `title` { title } when the first exchange named the conversation. One
// turn runs at a time per conversation (409 otherwise). A regenerate replaces
// the old answer only when the new one succeeds.

export const chatRouter = Router();

export const MAX_MESSAGE_LENGTH = 100_000;
const FALLBACK_TITLE_LENGTH = 60;

const updateSchema = z.object({
  title: z.string().max(MAX_TITLE_LENGTH).optional(),
  model: z.string().max(MAX_MODEL_LENGTH).nullable().optional(),
}).strict();

const createSchema = updateSchema.extend({
  projectId: z.number().int().positive().nullable().optional(),
}).strict();

const regenerateSchema = z.object({
  model: z.string().max(MAX_MODEL_LENGTH).nullable().optional(),
  /** The page can run Python (Pyodide): offer run_python to the model. */
  python: z.boolean().optional(),
}).strict();

const BUSY_MESSAGE = 'Ya hay una respuesta en curso en esta conversación.';

const messageSchema = z.object({
  content: z.string().max(MAX_MESSAGE_LENGTH).refine(s => s.trim().length > 0, 'content is empty'),
  model: z.string().max(MAX_MODEL_LENGTH).nullable().optional(),
  python: z.boolean().optional(),
}).strict();

// Generous bounds: oversized parts are clipped or dropped by the tool session,
// since refusing the post would leave the turn waiting.
const pythonResultSchema = z.object({
  runId: z.string().min(1).max(100),
  output: z.string().max(1_000_000),
  error: z.string().max(200_000).nullable(),
  images: z.array(z.string().max(4_000_000)).max(10),
}).strict();

// Public: the product name, so the sign-in screen can show it before a key.
chatRouter.get('/brand', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.json({ brand: productName() });
});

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

function loadOwned(req: Request, res: Response): Conversation | null {
  const id = idParam(req);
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

/** Whether the caller may pick this model. Without brand models the gateway decides. */
function modelAllowed(caller: PortalCaller, model: string | null | undefined): boolean {
  if (model === undefined || model === null || getBrandModels().length === 0) return true;
  const wanted = model.trim().toLowerCase();
  return modelsFor(caller).some(m => m.id.toLowerCase() === wanted);
}

chatRouter.get('/me', (_req: Request, res: Response) => {
  const { caller } = callerOf(res);
  res.json({
    name: caller.kind === 'client' ? caller.row.name : 'Main key',
    brand: productName(),
    models: modelsFor(caller),
    tools: { webSearch: searchAvailable(), pyodideBase: PYODIDE_BASE },
  });
});

chatRouter.use('/projects', chatProjectsRouter);

// What the assistant remembers about this key: listed and deletable by the user.
chatRouter.get('/memories', (_req: Request, res: Response) => {
  res.json({ memories: listMemories(callerOf(res).owner) });
});

chatRouter.delete('/memories', (_req: Request, res: Response) => {
  clearMemories(callerOf(res).owner);
  res.status(204).end();
});

chatRouter.delete('/memories/:id', (req: Request, res: Response) => {
  const id = idParam(req);
  if (id === null || !deleteMemory(callerOf(res).owner, id)) return notFound(res, 'Memory');
  res.status(204).end();
});

chatRouter.get('/conversations', (_req: Request, res: Response) => {
  res.json({ conversations: listConversations(callerOf(res).owner) });
});

chatRouter.post('/conversations', (req: Request, res: Response) => {
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues.map(i => i.message).join(', '));
  const { owner, caller } = callerOf(res);
  if (!modelAllowed(caller, parsed.data.model)) return badRequest(res, `Model '${parsed.data.model}' is not available to this key.`);
  if (parsed.data.projectId && !getProject(owner, parsed.data.projectId)) return notFound(res, 'Project');
  if (countConversations(owner) >= MAX_CONVERSATIONS_PER_KEY) {
    return conflict(res, `Límite de ${MAX_CONVERSATIONS_PER_KEY} conversaciones alcanzado: borra alguna para crear otra.`);
  }
  res.status(201).json(createConversation(owner, parsed.data));
});

chatRouter.get('/conversations/:id', (req: Request, res: Response) => {
  const conv = loadOwned(req, res);
  if (conv) res.json(conv);
});

chatRouter.patch('/conversations/:id', (req: Request, res: Response) => {
  const parsed = updateSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues.map(i => i.message).join(', '));
  const { owner, caller } = callerOf(res);
  if (!modelAllowed(caller, parsed.data.model)) return badRequest(res, `Model '${parsed.data.model}' is not available to this key.`);
  const id = idParam(req);
  const conv = id === null ? null : updateConversation(owner, id, parsed.data);
  if (!conv) return notFound(res);
  res.json(conv);
});

chatRouter.delete('/conversations/:id', (req: Request, res: Response) => {
  const id = idParam(req);
  if (id === null || !deleteConversation(callerOf(res).owner, id)) return notFound(res);
  res.status(204).end();
});

/** Applies a model the caller picked with this turn; false (and a 400) when not allowed. */
function applyModel(res: Response, conv: Conversation, model: string | null | undefined): Conversation | null {
  const { owner, caller } = callerOf(res);
  if (model === undefined || model === conv.model) return conv;
  if (!modelAllowed(caller, model)) {
    badRequest(res, `Model '${model}' is not available to this key.`);
    return null;
  }
  return updateConversation(owner, conv.id, { model });
}

chatRouter.post('/conversations/:id/messages', async (req: Request, res: Response) => {
  const parsed = messageSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues.map(i => i.message).join(', '));
  const loaded = loadOwned(req, res);
  if (!loaded) return;
  if (countMessages(loaded.id) >= MAX_MESSAGES_PER_CONVERSATION - 1) {
    return conflict(res, 'Esta conversación es demasiado larga: empieza un chat nuevo.');
  }
  if (!claimTurn(loaded.id)) return conflict(res, BUSY_MESSAGE);
  try {
    let conv = applyModel(res, loaded, parsed.data.model);
    if (!conv) return;
    const { owner, token } = callerOf(res);
    const content = parsed.data.content.trim();
    let first: { message: string; fallbackTitle: string } | null = null;
    if (conv.messages.length === 0 && conv.title === '') {
      first = { message: content, fallbackTitle: fallbackTitle(content) };
      conv = updateConversation(owner, conv.id, { title: first.fallbackTitle })!;
    }
    const userMessage = appendMessage(conv.id, { role: 'user', content });
    await runTurn(req, res, { owner, token, conv, regenerate: false, uptoId: userMessage.id, first, python: parsed.data.python === true });
  } finally {
    releaseTurn(loaded.id);
  }
});

chatRouter.post('/conversations/:id/regenerate', async (req: Request, res: Response) => {
  const parsed = regenerateSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues.map(i => i.message).join(', '));
  const loaded = loadOwned(req, res);
  if (!loaded) return;
  const uptoId = lastUserMessageId(loaded.id);
  if (uptoId === null) return badRequest(res, 'Nothing to regenerate');
  if (!claimTurn(loaded.id)) return conflict(res, BUSY_MESSAGE);
  try {
    const conv = applyModel(res, loaded, parsed.data.model);
    if (!conv) return;
    const { owner, token } = callerOf(res);
    await runTurn(req, res, { owner, token, conv, regenerate: true, uptoId, first: null, python: parsed.data.python === true });
  } finally {
    releaseTurn(loaded.id);
  }
});

// The browser's result of a run_python call the open turn is waiting for.
chatRouter.post('/conversations/:id/python-result', (req: Request, res: Response) => {
  const parsed = pythonResultSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed.error.issues.map(i => i.message).join(', '));
  const conv = loadOwned(req, res);
  if (!conv) return;
  const { runId, ...result } = parsed.data;
  if (!deliverPythonResult(conv.id, runId, result)) return notFound(res, 'Python run');
  res.status(204).end();
});

function fallbackTitle(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim();
  return line.length > FALLBACK_TITLE_LENGTH ? `${line.slice(0, FALLBACK_TITLE_LENGTH - 1)}…` : line;
}
