import { useState, type KeyboardEvent } from 'react'
import { ArrowUp, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ChatModel } from './chat-api'
import { S } from './chat-strings'

interface ChatComposerProps {
  models: ChatModel[]
  model: string | null
  streaming: boolean
  onModelChange: (id: string) => void
  onSend: (content: string) => void
  onStop: () => void
}

export function ChatComposer({ models, model, streaming, onModelChange, onSend, onStop }: ChatComposerProps) {
  const [text, setText] = useState('')

  function submit() {
    if (!text.trim() || streaming) return
    onSend(text)
    setText('')
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-4">
      <div className="rounded-2xl border bg-card p-2 shadow-sm focus-within:ring-2 focus-within:ring-ring/40">
        <textarea
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={S.composerPlaceholder}
          rows={1}
          className="field-sizing-content max-h-60 min-h-11 w-full resize-none bg-transparent px-2 py-2 text-base outline-none placeholder:text-muted-foreground md:text-sm"
          aria-label={S.composerPlaceholder}
        />
        <div className="flex items-center justify-between gap-2">
          {models.length > 1 ? (
            <select
              value={model ?? ''}
              onChange={e => onModelChange(e.target.value)}
              disabled={streaming}
              className="max-w-[60%] truncate rounded-lg border bg-background px-2 py-1 text-xs"
              aria-label={S.model}
            >
              {models.map(m => <option key={m.id} value={m.id}>{m.id}</option>)}
            </select>
          ) : <span />}
          {streaming ? (
            <Button size="icon" variant="outline" onClick={onStop} aria-label={S.stop}>
              <Square className="size-3.5 fill-current" />
            </Button>
          ) : (
            <Button size="icon" onClick={submit} disabled={!text.trim()} aria-label={S.send}>
              <ArrowUp />
            </Button>
          )}
        </div>
      </div>
      <p className="mt-2 text-center text-xs text-muted-foreground">{S.disclaimer}</p>
    </div>
  )
}
