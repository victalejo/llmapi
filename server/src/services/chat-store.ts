import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getDb } from '../db/index.js';

// Storage of the end-user chat (/chat): conversations owned by a gateway key
// (client_profiles.id, or 0 for the unified key) and their messages. Every read
// and write that starts from a conversation id is scoped by owner, so one key
// can never see or touch another key's conversations.

export const MAX_TITLE_LENGTH = 200;
export const MAX_MODEL_LENGTH = 200;
/** Messages sent to the model per turn; older ones stay stored but unsent. */
export const DEFAULT_HISTORY_MESSAGES = 40;
/** Storage caps per key and per conversation, so one key cannot grow the DB without bound. */
export const MAX_CONVERSATIONS_PER_KEY = 500;
export const MAX_MESSAGES_PER_CONVERSATION = 1000;

export type ChatRole = 'user' | 'assistant';

/** What an answer used: the tools it called and the web pages it drew on. */
export interface MessageMeta {
  tools?: Array<{ name: string; label: string; ok: boolean }>;
  sources?: Array<{ title: string; url: string }>;
  /** Python the answer ran in the user's browser, with what it printed. */
  python?: Array<{ code: string; output: string; error: string | null; images: string[] }>;
  /** Project documents the answer was given excerpts of. */
  documents?: Array<{ id: number; name: string }>;
}

export interface StoredMessage {
  id: number;
  role: ChatRole;
  content: string;
  model: string | null;
  isError: boolean;
  createdAt: number;
  meta?: MessageMeta;
}

export interface ConversationSummary {
  id: number;
  title: string;
  model: string | null;
  /** The project the conversation belongs to, or null. */
  projectId: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface Conversation extends ConversationSummary {
  messages: StoredMessage[];
}

export interface NewMessage {
  role: ChatRole;
  content: string;
  model?: string | null;
  isError?: boolean;
  meta?: MessageMeta | null;
}

interface ConversationRow {
  id: number;
  title: string;
  model: string | null;
  project_id: number | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface MessageRow {
  id: number;
  role: ChatRole;
  content: string;
  model: string | null;
  is_error: number;
  created_at_ms: number;
  meta_json: string | null;
}

function cleanTitle(title: string | undefined): string {
  return (title ?? '').trim().slice(0, MAX_TITLE_LENGTH);
}

function cleanModel(model: string | null | undefined): string | null {
  const value = (model ?? '').trim();
  return value ? value.slice(0, MAX_MODEL_LENGTH) : null;
}

function toSummary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    title: row.title,
    model: row.model,
    projectId: row.project_id ?? null,
    createdAt: row.created_at_ms,
    updatedAt: row.updated_at_ms,
  };
}

function parseMeta(raw: string | null): MessageMeta | undefined {
  if (!raw) return undefined;
  try {
    const meta = JSON.parse(raw) as unknown;
    return meta && typeof meta === 'object' ? (meta as MessageMeta) : undefined;
  } catch {
    return undefined;
  }
}

function serializeMeta(meta: MessageMeta | null | undefined): string | null {
  if (!meta) return null;
  const hasTools = (meta.tools?.length ?? 0) > 0;
  const hasSources = (meta.sources?.length ?? 0) > 0;
  const hasDocuments = (meta.documents?.length ?? 0) > 0;
  return hasTools || hasSources || hasDocuments ? JSON.stringify(meta) : null;
}

function toMessage(row: MessageRow): StoredMessage {
  const meta = parseMeta(row.meta_json);
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    model: row.model,
    isError: row.is_error === 1,
    createdAt: row.created_at_ms,
    ...(meta ? { meta } : {}),
  };
}

function ownedRow(owner: number, id: number): ConversationRow | undefined {
  return getDb().prepare(
    'SELECT id, title, model, project_id, created_at_ms, updated_at_ms FROM chat_conversations WHERE id = ? AND owner_key_id = ?',
  ).get(id, owner) as ConversationRow | undefined;
}

function messagesOf(conversationId: number): StoredMessage[] {
  const rows = getDb().prepare(
    'SELECT id, role, content, model, is_error, created_at_ms, meta_json FROM chat_messages WHERE conversation_id = ? ORDER BY id',
  ).all(conversationId) as MessageRow[];
  return rows.map(toMessage);
}

export function listConversations(owner: number): ConversationSummary[] {
  const rows = getDb().prepare(
    'SELECT id, title, model, project_id, created_at_ms, updated_at_ms FROM chat_conversations WHERE owner_key_id = ? ORDER BY updated_at_ms DESC, id DESC',
  ).all(owner) as ConversationRow[];
  return rows.map(toSummary);
}

export function getConversation(owner: number, id: number): Conversation | null {
  const row = ownedRow(owner, id);
  return row ? { ...toSummary(row), messages: messagesOf(row.id) } : null;
}

export function createConversation(
  owner: number,
  input: { title?: string; model?: string | null; projectId?: number | null } = {},
  now = Date.now(),
): Conversation {
  const result = getDb().prepare(
    'INSERT INTO chat_conversations (owner_key_id, title, model, project_id, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(owner, cleanTitle(input.title), cleanModel(input.model), input.projectId ?? null, now, now);
  return getConversation(owner, Number(result.lastInsertRowid))!;
}

export function updateConversation(
  owner: number,
  id: number,
  input: { title?: string; model?: string | null },
): Conversation | null {
  const row = ownedRow(owner, id);
  if (!row) return null;
  const title = input.title === undefined ? row.title : cleanTitle(input.title);
  const model = input.model === undefined ? row.model : cleanModel(input.model);
  getDb().prepare('UPDATE chat_conversations SET title = ?, model = ? WHERE id = ?').run(title, model, id);
  return getConversation(owner, id);
}

export function deleteConversation(owner: number, id: number): boolean {
  return getDb().prepare('DELETE FROM chat_conversations WHERE id = ? AND owner_key_id = ?').run(id, owner).changes > 0;
}

/** Delete every conversation of an owner (a client key being removed). */
export function deleteConversationsOf(owner: number): number {
  return getDb().prepare('DELETE FROM chat_conversations WHERE owner_key_id = ?').run(owner).changes;
}

/**
 * Append a message and move the conversation to the top of its owner's list.
 * The caller has already checked ownership (it loaded the conversation).
 */
export function appendMessage(conversationId: number, message: NewMessage, now = Date.now()): StoredMessage {
  const db = getDb();
  const result = db.prepare(
    'INSERT INTO chat_messages (conversation_id, role, content, model, is_error, created_at_ms, meta_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(conversationId, message.role, message.content, cleanModel(message.model), message.isError ? 1 : 0, now, serializeMeta(message.meta));
  db.prepare('UPDATE chat_conversations SET updated_at_ms = ? WHERE id = ?').run(now, conversationId);
  const row = db.prepare(
    'SELECT id, role, content, model, is_error, created_at_ms, meta_json FROM chat_messages WHERE id = ?',
  ).get(Number(result.lastInsertRowid)) as MessageRow;
  return toMessage(row);
}

export function countConversations(owner: number): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM chat_conversations WHERE owner_key_id = ?').get(owner) as { n: number }).n;
}

export function countMessages(conversationId: number): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ?').get(conversationId) as { n: number }).n;
}

/** Id of the conversation's last user message, or null when it has none. */
export function lastUserMessageId(conversationId: number): number | null {
  const row = getDb().prepare(
    "SELECT MAX(id) AS id FROM chat_messages WHERE conversation_id = ? AND role = 'user'",
  ).get(conversationId) as { id: number | null };
  return row.id;
}

/** Remove the assistant messages at the end of a conversation (regenerate). */
export function dropTrailingAssistant(conversationId: number): number {
  const messages = messagesOf(conversationId);
  const lastUser = messages.map(m => m.role).lastIndexOf('user');
  const trailing = messages.slice(lastUser + 1).filter(m => m.role === 'assistant');
  if (trailing.length === 0) return 0;
  const stmt = getDb().prepare('DELETE FROM chat_messages WHERE id = ?');
  for (const m of trailing) stmt.run(m.id);
  return trailing.length;
}

/**
 * The conversation as the model sees it: no error bubbles, newest N messages,
 * optionally only up to message `uptoId` (a regenerate answers the last user
 * message while the old answer is still stored).
 */
export function historyForModel(
  conversationId: number,
  maxMessages = DEFAULT_HISTORY_MESSAGES,
  uptoId: number | null = null,
): ChatMessage[] {
  const rows = getDb().prepare(`
    SELECT role, content FROM chat_messages
    WHERE conversation_id = ? AND is_error = 0 AND content <> '' AND id <= ?
    ORDER BY id DESC LIMIT ?
  `).all(conversationId, uptoId ?? Number.MAX_SAFE_INTEGER, maxMessages) as Array<{ role: ChatRole; content: string }>;
  return rows.reverse().map(m => ({ role: m.role, content: m.content }));
}

/** Tools whose output is text from the web, which may carry planted instructions. */
const WEB_TOOLS = ['web_search', 'read_url'];

/**
 * Whether an answer in this conversation (up to message `uptoId`) used web
 * content. Such text stays in the history the model reads, so it taints the
 * rest of the conversation, not only its own turn.
 */
export function usedWebContent(conversationId: number, uptoId: number | null = null): boolean {
  const rows = getDb().prepare(`
    SELECT meta_json FROM chat_messages
    WHERE conversation_id = ? AND meta_json IS NOT NULL AND id <= ?
  `).all(conversationId, uptoId ?? Number.MAX_SAFE_INTEGER) as Array<{ meta_json: string }>;
  return rows.some(row => {
    const meta = parseMeta(row.meta_json);
    // Project documents are third-party text too (a downloaded PDF, a repo).
    return (meta?.tools?.some(t => WEB_TOOLS.includes(t.name)) ?? false) || (meta?.documents?.length ?? 0) > 0;
  });
}
