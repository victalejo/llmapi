import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChatApiError,
  chatApi,
  streamReply,
  type ChatMe,
  type Conversation,
  type ConversationSummary,
  type StoredMessage,
  type StreamEvent,
  type ToolActivity,
} from './chat-api'
import { S } from './chat-strings'
import { PythonRunner } from './python-runner'

// State and actions of the chat screen: the conversation list, the open
// conversation, the chosen model and the answer being streamed.

export interface ChatState {
  conversations: ConversationSummary[]
  active: Conversation | null
  model: string | null
  /** Text of the answer while it streams; null when idle. */
  streaming: string | null
  /** Tool calls of the answer being streamed. */
  activity: ToolActivity[]
  /** Project a new chat starts in (the open project), or null. */
  projectId: number | null
  error: string | null
}

export interface ChatActions {
  select: (id: number) => Promise<void>
  /** Leaves the open conversation; a new chat then starts in `projectId`. */
  newChat: (projectId?: number | null) => void
  send: (content: string) => Promise<void>
  regenerate: () => Promise<void>
  stop: () => void
  rename: (id: number, title: string) => Promise<void>
  remove: (id: number) => Promise<void>
  setModel: (model: string) => void
  /** Reloads the conversation list (e.g. after a project was deleted); quiet: no error shown. */
  reload: (quiet?: boolean) => Promise<void>
}

let localId = -1

function localMessage(role: 'user' | 'assistant', content: string, model: string | null, isError = false): StoredMessage {
  localId -= 1
  return { id: localId, role, content, model, isError, createdAt: Date.now() }
}

const FALLBACK_TITLE_LENGTH = 60

/** Same fallback title the server gives a new conversation. */
function fallbackTitle(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim()
  return line.length > FALLBACK_TITLE_LENGTH ? `${line.slice(0, FALLBACK_TITLE_LENGTH - 1)}…` : line
}

function withMessage(conv: Conversation, message: StoredMessage): Conversation {
  return { ...conv, messages: [...conv.messages, message] }
}

function withoutTrailingAssistant(conv: Conversation): Conversation {
  const lastUser = conv.messages.map(m => m.role).lastIndexOf('user')
  return { ...conv, messages: conv.messages.slice(0, lastUser + 1) }
}

export function useChat(apiKey: string, me: ChatMe, onUnauthorized: () => void): [ChatState, ChatActions] {
  const defaultModel = me.models[0]?.id ?? null
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [active, setActive] = useState<Conversation | null>(null)
  const [model, setModelState] = useState<string | null>(defaultModel)
  const [streaming, setStreaming] = useState<string | null>(null)
  const [activity, setActivity] = useState<ToolActivity[]>([])
  const [projectId, setProjectId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  // Set synchronously so a double Enter cannot start two turns before
  // `streaming` re-renders.
  const busyRef = useRef(false)

  const fail = useCallback((err: unknown) => {
    if (err instanceof ChatApiError && err.status === 401) {
      onUnauthorized()
      return
    }
    setError(err instanceof Error ? err.message : S.loadError)
  }, [onUnauthorized])

  const refreshList = useCallback(async (quiet = false) => {
    try {
      setConversations((await chatApi.list(apiKey)).conversations)
    } catch (err) {
      // A background refresh stays quiet about a passing network error.
      if (!quiet || (err instanceof ChatApiError && err.status === 401)) fail(err)
    }
  }, [apiKey, fail])

  useEffect(() => {
    let cancelled = false
    chatApi.list(apiKey)
      .then(res => { if (!cancelled) setConversations(res.conversations) })
      .catch(err => { if (!cancelled) fail(err) })
    return () => { cancelled = true }
  }, [apiKey, fail])

  const select = useCallback(async (id: number) => {
    if (streaming !== null) return
    try {
      const conv = await chatApi.get(apiKey, id)
      setActive(conv)
      setProjectId(conv.projectId)
      setModelState(conv.model ?? defaultModel)
      setError(null)
    } catch (err) {
      fail(err)
    }
  }, [apiKey, defaultModel, fail, streaming])

  const newChat = useCallback((project: number | null = null) => {
    if (streaming !== null) return
    setActive(null)
    setProjectId(project)
    setError(null)
  }, [streaming])

  // Python runs in this browser when the server says where Pyodide lives.
  const pyodideBase = me.tools?.pyodideBase
  const runner = useMemo(() => (pyodideBase ? new PythonRunner(pyodideBase) : null), [pyodideBase])
  useEffect(() => () => runner?.reset(), [runner])

  const runStream = useCallback(async (conv: Conversation, content?: string) => {
    busyRef.current = true
    const controller = new AbortController()
    abortRef.current = controller
    setStreaming('')
    setActivity([])
    setError(null)
    let text = ''
    const onEvent = (event: StreamEvent) => {
      if (event.type === 'delta') {
        text += event.text
        setStreaming(text)
      } else if (event.type === 'done') {
        setActive(current => current && current.id === conv.id ? withMessage(current, event.message) : current)
        setStreaming(null)
      } else if (event.type === 'error') {
        setActive(current => current && current.id === conv.id
          ? withMessage(current, localMessage('assistant', event.message, conv.model, true))
          : current)
        setStreaming(null)
      } else if (event.type === 'python') {
        void runPython(event.runId, event.code)
      } else if (event.type === 'tool') {
        const { id, label, state } = event
        setActivity(list => (list.some(a => a.id === id)
          ? list.map(a => (a.id === id ? { id, label, state } : a))
          : [...list, { id, label, state }]))
      } else {
        setConversations(list => list.map(c => (c.id === conv.id ? { ...c, title: event.title } : c)))
        setActive(current => current && current.id === conv.id ? { ...current, title: event.title } : current)
      }
    }
    // Runs code the model sent and hands the result back to the waiting turn.
    const runPython = async (runId: string, code: string) => {
      if (!runner) return
      const result = await runner.run(code, controller.signal)
      if (controller.signal.aborted) return
      try {
        await chatApi.pythonResult(apiKey, conv.id, { runId, ...result })
      } catch {
        // The turn gave up waiting; it already told the model.
      }
    }
    try {
      await streamReply({
        key: apiKey,
        conversationId: conv.id,
        content,
        model: conv.model,
        python: runner !== null,
        signal: controller.signal,
        onEvent,
      })
    } catch (err) {
      if (controller.signal.aborted) {
        if (text) setActive(current => current && current.id === conv.id ? withMessage(current, localMessage('assistant', text, conv.model)) : current)
      } else {
        fail(err)
      }
    } finally {
      abortRef.current = null
      setStreaming(null)
      setActivity([])
      busyRef.current = false
      void refreshList()
      // The server's copy is the truth (a failed regenerate keeps the old
      // answer, a cut-off one is stored as partial text plus an error).
      try {
        const saved = await chatApi.get(apiKey, conv.id)
        setActive(current => (current && current.id === conv.id ? saved : current))
      } catch {
        // Keep the local copy; the next selection reloads it.
      }
    }
  }, [apiKey, fail, refreshList, runner])

  const send = useCallback(async (content: string) => {
    const text = content.trim()
    if (!text || busyRef.current) return
    busyRef.current = true
    let conv = active
    try {
      if (!conv) {
        const created = await chatApi.create(apiKey, model, projectId)
        conv = created.title ? created : { ...created, title: fallbackTitle(text) }
        const summary = conv
        setConversations(list => [summary, ...list])
      }
    } catch (err) {
      busyRef.current = false
      fail(err)
      return
    }
    const current: Conversation = withMessage({ ...conv, model }, localMessage('user', text, null))
    setActive(current)
    await runStream(current, text)
  }, [active, apiKey, fail, model, projectId, runStream])

  const regenerate = useCallback(async () => {
    if (!active || busyRef.current) return
    const trimmed = { ...withoutTrailingAssistant(active), model }
    setActive(trimmed)
    await runStream(trimmed)
  }, [active, model, runStream])

  const stop = useCallback(() => abortRef.current?.abort(), [])

  const rename = useCallback(async (id: number, title: string) => {
    try {
      const updated = await chatApi.rename(apiKey, id, title)
      setConversations(list => list.map(c => (c.id === id ? { ...c, title: updated.title } : c)))
      setActive(current => (current && current.id === id ? { ...current, title: updated.title } : current))
    } catch (err) {
      fail(err)
    }
  }, [apiKey, fail])

  const remove = useCallback(async (id: number) => {
    try {
      await chatApi.remove(apiKey, id)
      setConversations(list => list.filter(c => c.id !== id))
      setActive(current => (current && current.id === id ? null : current))
    } catch (err) {
      fail(err)
    }
  }, [apiKey, fail])

  const setModel = useCallback((next: string) => setModelState(next), [])

  return [
    { conversations, active, model, streaming, activity, projectId, error },
    { select, newChat, send, regenerate, stop, rename, remove, setModel, reload: refreshList },
  ]
}
