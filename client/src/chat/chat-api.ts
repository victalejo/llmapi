// Client of the end-user chat API (server: routes/chat.ts). Authenticates with
// the user's own gateway key, kept in localStorage so friends stay signed in.

export const CHAT_KEY_STORAGE = 'chat.apiKey'
const PORTAL_KEY_STORAGE = 'portal_key'

export interface ChatModel {
  id: string
  description: string
  persona: boolean
}

export interface ChatMe {
  name: string
  brand: string
  models: ChatModel[]
  /** pyodideBase: where the page loads Python from (absent: no Python). */
  tools?: { webSearch: boolean; pyodideBase?: string }
}

/** What an answer used: the tools it called and the web pages it drew on. */
export interface MessageMeta {
  tools?: Array<{ name: string; label: string; ok: boolean }>
  sources?: Array<{ title: string; url: string }>
  documents?: Array<{ id: number; name: string }>
  /** Python the answer ran in this browser, with what it printed. */
  python?: PythonRun[]
}

export interface PythonRun {
  code: string
  output: string
  error: string | null
  images: string[]
}

export interface StoredMessage {
  id: number
  role: 'user' | 'assistant'
  content: string
  model: string | null
  isError: boolean
  createdAt: number
  meta?: MessageMeta
}

export interface Memory {
  id: number
  content: string
  createdAt: number
}

export type ToolState = 'running' | 'done' | 'failed'

/** A tool call of the answer being streamed. */
export interface ToolActivity {
  id: string
  label: string
  state: ToolState
}

export interface ConversationSummary {
  id: number
  title: string
  model: string | null
  projectId: number | null
  createdAt: number
  updatedAt: number
}

export interface Conversation extends ConversationSummary {
  messages: StoredMessage[]
}

export type DocumentStatus = 'indexing' | 'ready' | 'failed'

export interface ProjectDocument {
  id: number
  name: string
  chars: number
  status: DocumentStatus
  createdAt: number
}

export interface ProjectSummary {
  id: number
  name: string
  instructions: string
  documentCount: number
  createdAt: number
  updatedAt: number
}

export interface Project extends ProjectSummary {
  documents: ProjectDocument[]
}

/** When a task runs, in its time zone. days: 0 = Sunday. */
export type TaskSchedule =
  | { kind: 'once'; date: string; time: string }
  | { kind: 'weekly'; days: number[]; time: string }

export type RunStatus = 'ok' | 'failed'

export interface ChatTask {
  /** Saved by a key that has since been regenerated: its webhook may not be the user's. */
  keyChanged: boolean
  id: number
  name: string
  prompt: string
  model: string | null
  schedule: TaskSchedule
  timezone: string
  enabled: boolean
  webhookUrl: string | null
  webhookSecret: string | null
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: RunStatus | null
  lastError: string | null
  lastConversationId: number | null
  lastWebhookStatus: RunStatus | null
  lastWebhookError: string | null
  running: boolean
  createdAt: number
  updatedAt: number
}

export interface TaskInput {
  name: string
  prompt: string
  model: string | null
  schedule: TaskSchedule
  timezone: string
  webhookUrl: string | null
  enabled?: boolean
}

export type WebhookTest = { ok: true; status: number } | { ok: false; error: string }

export class ChatApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function readStoredKey(): string {
  try {
    return window.localStorage.getItem(CHAT_KEY_STORAGE)
      || window.sessionStorage.getItem(PORTAL_KEY_STORAGE)
      || ''
  } catch {
    return ''
  }
}

export function storeKey(key: string): void {
  try {
    if (key) window.localStorage.setItem(CHAT_KEY_STORAGE, key)
    else window.localStorage.removeItem(CHAT_KEY_STORAGE)
  } catch {
    // Storage blocked: the key still works for this page load.
  }
}

async function errorOf(res: Response): Promise<ChatApiError> {
  const body = await res.json().catch(() => null) as { error?: { message?: string } } | null
  return new ChatApiError(res.status, body?.error?.message ?? `Error ${res.status}`)
}

async function request<T>(key: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/chat/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw await errorOf(res)
  if (res.status === 204) return undefined as T
  return res.json() as Promise<T>
}

/** The product name, readable without a key (sign-in screen). */
export async function fetchBrand(): Promise<string | null> {
  try {
    const res = await fetch('/chat/api/brand')
    if (!res.ok) return null
    const body = await res.json() as { brand?: unknown }
    return typeof body.brand === 'string' && body.brand ? body.brand : null
  } catch {
    return null
  }
}

export const chatApi = {
  me: (key: string) => request<ChatMe>(key, 'GET', '/me'),
  list: (key: string) => request<{ conversations: ConversationSummary[] }>(key, 'GET', '/conversations'),
  get: (key: string, id: number) => request<Conversation>(key, 'GET', `/conversations/${id}`),
  create: (key: string, model: string | null, projectId: number | null = null) =>
    request<Conversation>(key, 'POST', '/conversations', projectId ? { model, projectId } : { model }),
  rename: (key: string, id: number, title: string) => request<Conversation>(key, 'PATCH', `/conversations/${id}`, { title }),
  remove: (key: string, id: number) => request<void>(key, 'DELETE', `/conversations/${id}`),
  memories: (key: string) => request<{ memories: Memory[] }>(key, 'GET', '/memories'),
  forget: (key: string, id: number) => request<void>(key, 'DELETE', `/memories/${id}`),
  forgetAll: (key: string) => request<void>(key, 'DELETE', '/memories'),
  pythonResult: (key: string, conversationId: number, result: { runId: string; output: string; error: string | null; images: string[] }) =>
    request<void>(key, 'POST', `/conversations/${conversationId}/python-result`, result),
  projects: (key: string) => request<{ projects: ProjectSummary[] }>(key, 'GET', '/projects'),
  project: (key: string, id: number) => request<Project>(key, 'GET', `/projects/${id}`),
  createProject: (key: string, name: string) => request<Project>(key, 'POST', '/projects', { name }),
  updateProject: (key: string, id: number, patch: { name?: string; instructions?: string }) =>
    request<Project>(key, 'PATCH', `/projects/${id}`, patch),
  removeProject: (key: string, id: number) => request<void>(key, 'DELETE', `/projects/${id}`),
  addDocument: (key: string, projectId: number, doc: { name: string; content: string }) =>
    request<ProjectDocument>(key, 'POST', `/projects/${projectId}/documents`, doc),
  removeDocument: (key: string, projectId: number, id: number) =>
    request<void>(key, 'DELETE', `/projects/${projectId}/documents/${id}`),
  tasks: (key: string) => request<{ tasks: ChatTask[] }>(key, 'GET', '/tasks'),
  createTask: (key: string, input: TaskInput) => request<ChatTask>(key, 'POST', '/tasks', input),
  updateTask: (key: string, id: number, patch: Partial<TaskInput> & { rotateSecret?: boolean }) =>
    request<ChatTask>(key, 'PATCH', `/tasks/${id}`, patch),
  removeTask: (key: string, id: number) => request<void>(key, 'DELETE', `/tasks/${id}`),
  runTask: (key: string, id: number) => request<ChatTask>(key, 'POST', `/tasks/${id}/run`),
  testWebhook: (key: string, id: number) => request<WebhookTest>(key, 'POST', `/tasks/${id}/test-webhook`),
}

export type StreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; message: StoredMessage }
  | { type: 'error'; message: string }
  | { type: 'title'; title: string }
  | ({ type: 'tool' } & ToolActivity)
  /** The model asks this page to run Python; post the result to python-result. */
  | { type: 'python'; runId: string; code: string }

const TOOL_STATES: readonly string[] = ['running', 'done', 'failed']

/**
 * Splits an SSE buffer into complete events and the unfinished tail. Pure, so
 * it is tested without a network.
 */
export function parseSseBuffer(buffer: string): { events: StreamEvent[]; rest: string } {
  const blocks = buffer.split('\n\n')
  const rest = blocks.pop() ?? ''
  const events: StreamEvent[] = []
  for (const block of blocks) {
    const name = /^event: (.+)$/m.exec(block)?.[1]?.trim()
    const raw = /^data: (.+)$/m.exec(block)?.[1]
    if (!name || !raw) continue
    let data: Record<string, unknown>
    try {
      data = JSON.parse(raw) as Record<string, unknown>
    } catch {
      continue
    }
    if (name === 'delta' && typeof data.text === 'string') events.push({ type: 'delta', text: data.text })
    else if (name === 'done' && data.message) events.push({ type: 'done', message: data.message as StoredMessage })
    else if (name === 'error' && typeof data.message === 'string') events.push({ type: 'error', message: data.message })
    else if (name === 'title' && typeof data.title === 'string') events.push({ type: 'title', title: data.title })
    else if (name === 'tool' && typeof data.id === 'string' && typeof data.label === 'string' && TOOL_STATES.includes(String(data.state))) {
      events.push({ type: 'tool', id: data.id, label: data.label, state: data.state as ToolState })
    } else if (name === 'python' && typeof data.runId === 'string' && typeof data.code === 'string') {
      events.push({ type: 'python', runId: data.runId, code: data.code })
    }
  }
  return { events, rest }
}

interface StreamOptions {
  key: string
  conversationId: number
  /** Message to send; omit to regenerate the last answer. */
  content?: string
  model?: string | null
  /** This page can run Python: the model gets run_python. */
  python?: boolean
  signal: AbortSignal
  onEvent: (event: StreamEvent) => void
}

export async function streamReply(opts: StreamOptions): Promise<void> {
  const path = opts.content === undefined
    ? `/conversations/${opts.conversationId}/regenerate`
    : `/conversations/${opts.conversationId}/messages`
  const res = await fetch(`/chat/api${path}`, {
    method: 'POST',
    signal: opts.signal,
    headers: { Authorization: `Bearer ${opts.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(opts.content === undefined ? {} : { content: opts.content }),
      model: opts.model,
      ...(opts.python ? { python: true } : {}),
    }),
  })
  if (!res.ok || !res.body) throw await errorOf(res)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parsed = parseSseBuffer(buffer)
    buffer = parsed.rest
    parsed.events.forEach(opts.onEvent)
  }
  parseSseBuffer(`${buffer}\n\n`).events.forEach(opts.onEvent)
}
