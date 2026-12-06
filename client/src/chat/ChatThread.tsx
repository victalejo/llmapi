import { useEffect, useRef } from 'react'
import { Check, CircleAlert, ExternalLink, FileText, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/copy-button'
import { Markdown } from '@/components/markdown'
import { cn } from '@/lib/utils'
import type { ChatModel, MessageMeta, StoredMessage, ToolActivity } from './chat-api'
import { S } from './chat-strings'
import { PythonRuns } from './PythonRuns'

interface ChatThreadProps {
  userName: string
  models: ChatModel[]
  messages: StoredMessage[]
  streaming: string | null
  activity: ToolActivity[]
  onRegenerate: () => void
  onPickModel: (id: string) => void
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function Sources({ meta }: { meta?: MessageMeta }) {
  // One chip per site: two pages of the same site read as a duplicate.
  const sources = (meta?.sources ?? []).filter((source, i, all) =>
    all.findIndex(other => hostOf(other.url) === hostOf(source.url)) === i)
  if (sources.length === 0) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted-foreground">{S.sources}:</span>
      {sources.map(source => (
        <a
          key={source.url}
          href={source.url}
          target="_blank"
          rel="noopener noreferrer"
          title={source.title}
          className="inline-flex max-w-56 items-center gap-1 truncate rounded-full border bg-card px-2 py-0.5 text-muted-foreground transition-colors hover:text-foreground"
        >
          <span className="truncate">{hostOf(source.url)}</span>
          <ExternalLink className="size-3 shrink-0" />
        </a>
      ))}
    </div>
  )
}

function UsedDocuments({ meta }: { meta?: MessageMeta }) {
  const documents = meta?.documents ?? []
  if (documents.length === 0) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted-foreground">{S.usedDocuments}:</span>
      {documents.map(doc => (
        <span key={doc.id} title={doc.name} className="inline-flex max-w-56 items-center gap-1 rounded-full border bg-card px-2 py-0.5 text-muted-foreground">
          <FileText className="size-3 shrink-0" />
          <span className="truncate">{doc.name.split('/').pop()}</span>
        </span>
      ))}
    </div>
  )
}

function Activity({ items }: { items: ToolActivity[] }) {
  if (items.length === 0) return null
  return (
    <ul className="mb-2 space-y-1 text-xs text-muted-foreground">
      {items.map(item => (
        <li key={item.id} className="flex items-center gap-1.5">
          {item.state === 'running' && <Loader2 className="size-3.5 animate-spin" />}
          {item.state === 'done' && <Check className="size-3.5 text-emerald-600" />}
          {item.state === 'failed' && <CircleAlert className="size-3.5 text-destructive" />}
          <span className="truncate">{item.label}</span>
        </li>
      ))}
    </ul>
  )
}

function Bubble({ message }: { message: StoredMessage }) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-primary px-4 py-2.5 text-sm text-primary-foreground">
          {message.content}
        </div>
      </div>
    )
  }
  return (
    <div className={cn('group/msg', message.isError && 'rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-destructive')}>
      {message.isError ? <p className="text-sm">{message.content}</p> : <Markdown>{message.content}</Markdown>}
      {!message.isError && <PythonRuns runs={message.meta?.python} />}
      {!message.isError && <Sources meta={message.meta} />}
      {!message.isError && <UsedDocuments meta={message.meta} />}
      {!message.isError && (
        <div className="mt-1 opacity-0 transition-opacity group-hover/msg:opacity-100">
          <CopyButton text={message.content} label={S.copy} />
        </div>
      )}
    </div>
  )
}

function EmptyState({ userName, models, onPickModel }: Pick<ChatThreadProps, 'userName' | 'models' | 'onPickModel'>) {
  return (
    <div className="mx-auto flex max-w-2xl flex-col items-center gap-6 px-4 pt-[18vh] text-center">
      <h1 className="text-2xl font-semibold">{S.emptyGreeting(userName)}</h1>
      {models.length > 1 && (
        <div className="grid w-full gap-2 sm:grid-cols-2">
          {models.map(m => (
            <button
              key={m.id}
              type="button"
              onClick={() => onPickModel(m.id)}
              className="rounded-xl border bg-card px-4 py-3 text-left text-sm transition-colors hover:bg-muted/60"
            >
              <span className="block font-medium">{m.id}</span>
              {m.description && <span className="block text-xs text-muted-foreground">{m.description}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function ChatThread({ userName, models, messages, streaming, activity, onRegenerate, onPickModel }: ChatThreadProps) {
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, streaming, activity.length])

  if (messages.length === 0 && streaming === null) {
    return <EmptyState userName={userName} models={models} onPickModel={onPickModel} />
  }

  const last = messages[messages.length - 1]
  // Also after a stopped answer that left nothing: the last message is the user's.
  const canRegenerate = streaming === null && last !== undefined

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
      {messages.map(m => <Bubble key={m.id} message={m} />)}
      {streaming !== null && (
        <div aria-live="polite">
          <Activity items={activity} />
          {streaming
            ? <Markdown>{streaming}</Markdown>
            : activity.length === 0 && <span className="inline-block size-2 animate-pulse rounded-full bg-muted-foreground" />}
        </div>
      )}
      {canRegenerate && (
        <div>
          <Button size="sm" variant="ghost" onClick={onRegenerate}>
            <RefreshCw /> {S.regenerate}
          </Button>
        </div>
      )}
      <div ref={endRef} />
    </div>
  )
}
