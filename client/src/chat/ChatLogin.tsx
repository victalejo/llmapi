import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ChatApiError, chatApi, type ChatMe } from './chat-api'
import { S } from './chat-strings'

interface ChatLoginProps {
  brand: string
  onLogin: (key: string, me: ChatMe) => void
}

export function ChatLogin({ brand, onLogin }: ChatLoginProps) {
  const [key, setKey] = useState('')
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const value = key.trim()
    if (!value) return
    setChecking(true)
    setError(null)
    try {
      onLogin(value, await chatApi.me(value))
    } catch (err) {
      setError(err instanceof ChatApiError && err.status === 401 ? S.loginInvalid : S.loginError)
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl border bg-card p-6 shadow-sm">
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{brand}</p>
          <h1 className="text-xl font-semibold">{S.loginTitle}</h1>
          <p className="text-sm text-muted-foreground">{S.loginHint}</p>
        </div>
        <Input
          type="password"
          autoComplete="current-password"
          autoFocus
          value={key}
          onChange={e => setKey(e.target.value)}
          placeholder={S.loginPlaceholder}
          aria-label={S.loginPlaceholder}
        />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" className="w-full" disabled={checking || !key.trim()}>
          {checking ? S.loginChecking : S.loginButton}
        </Button>
      </form>
    </div>
  )
}
