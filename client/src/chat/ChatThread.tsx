import { useEffect, useRef } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/copy-button'
import { Markdown } from '@/components/markdown'
import { cn } from '@/lib/utils'
import type { ChatModel, StoredMessage } from './chat-api'
import { S } from './chat-strings'

interface ChatThreadProps {
  userName: string
  models: ChatModel[]
  messages: StoredMessage[]
  streaming: string | null
  onRegenerate: () => void
  onPickModel: (id: string) => void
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

export function ChatThread({ userName, models, messages, streaming, onRegenerate, onPickModel }: ChatThreadProps) {
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, streaming])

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
          {streaming ? <Markdown>{streaming}</Markdown> : <span className="inline-block size-2 animate-pulse rounded-full bg-muted-foreground" />}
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
