import { useCallback, useEffect, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogPopup, DialogTitle } from '@/components/ui/dialog'
import { ChatApiError, chatApi, type Memory } from './chat-api'
import { S } from './chat-strings'

// What the assistant remembers about the user, with a way to forget it.

interface ChatMemoryProps {
  apiKey: string
  open: boolean
  onClose: () => void
  onUnauthorized: () => void
}

export function ChatMemory({ apiKey, open, onClose, onUnauthorized }: ChatMemoryProps) {
  const [memories, setMemories] = useState<Memory[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmAll, setConfirmAll] = useState(false)

  const fail = useCallback((err: unknown) => {
    if (err instanceof ChatApiError && err.status === 401) onUnauthorized()
    else setError(err instanceof Error ? err.message : S.loadError)
  }, [onUnauthorized])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    chatApi.memories(apiKey)
      .then(res => { if (!cancelled) { setMemories(res.memories); setError(null) } })
      .catch(err => { if (!cancelled) fail(err) })
    return () => { cancelled = true }
  }, [apiKey, fail, open])

  const forget = async (id: number) => {
    try {
      await chatApi.forget(apiKey, id)
      setMemories(list => list?.filter(m => m.id !== id) ?? null)
    } catch (err) {
      fail(err)
    }
  }

  const forgetAll = async () => {
    try {
      await chatApi.forgetAll(apiKey)
      setMemories([])
      setConfirmAll(false)
    } catch (err) {
      fail(err)
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) { setConfirmAll(false); onClose() } }}>
      <DialogPopup>
        <div className="mb-3 flex items-start justify-between gap-4">
          <div>
            <DialogTitle>{S.memoryTitle}</DialogTitle>
            <p className="mt-1 text-sm text-muted-foreground">{S.memoryHint}</p>
          </div>
          <DialogClose
            aria-label={S.close}
            className="-mr-1 rounded-lg p-1 text-muted-foreground/70 transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <X className="size-4" />
          </DialogClose>
        </div>
        {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
        {memories === null && !error && <p className="text-sm text-muted-foreground">{S.loading}</p>}
        {memories?.length === 0 && <p className="text-sm text-muted-foreground">{S.memoryEmpty}</p>}
        {memories && memories.length > 0 && (
          <>
            <ul className="divide-y rounded-xl border">
              {memories.map(m => (
                <li key={m.id} className="flex items-start gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 break-words">{m.content}</span>
                  <Button size="icon-xs" variant="ghost" aria-label={S.forget} onClick={() => void forget(m.id)}>
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex justify-end gap-2 text-sm">
              {confirmAll ? (
                <>
                  <span className="self-center text-muted-foreground">{S.forgetAllConfirm}</span>
                  <Button size="sm" variant="destructive" onClick={() => void forgetAll()}>{S.yes}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmAll(false)}>{S.no}</Button>
                </>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setConfirmAll(true)}>{S.forgetAll}</Button>
              )}
            </div>
          </>
        )}
      </DialogPopup>
    </Dialog>
  )
}
