import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'

// Gateway identity prompt (Settings → General): a system message the server
// puts first in every chat request, so every model presents itself the same
// way. Empty turns it off.

export const MAX_IDENTITY_PROMPT_LENGTH = 8000

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

export function IdentityPromptSetting({ open }: { open: boolean }) {
  const { t } = useI18n()
  const [saved, setSaved] = useState('')
  const [draft, setDraft] = useState('')
  const [state, setState] = useState<SaveState>('idle')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    apiFetch<{ prompt: string }>('/api/settings/identity-prompt')
      .then(res => {
        if (cancelled || typeof res.prompt !== 'string') return
        setSaved(res.prompt)
        setDraft(res.prompt)
      })
      .catch(() => { /* keep empty when offline/test env */ })
    return () => { cancelled = true }
  }, [open])

  function save(prompt: string) {
    setState('saving')
    apiFetch<{ prompt: string }>('/api/settings/identity-prompt', {
      method: 'PUT',
      body: JSON.stringify({ prompt }),
    })
      .then(res => {
        setSaved(res.prompt)
        setDraft(res.prompt)
        setState('saved')
      })
      .catch(() => setState('error'))
  }

  const dirty = draft.trim() !== saved
  const tooLong = draft.length > MAX_IDENTITY_PROMPT_LENGTH

  return (
    <div className="space-y-2">
      <Textarea
        aria-label={t('settings.identityPrompt')}
        value={draft}
        onChange={e => { setDraft(e.target.value); setState('idle') }}
        placeholder={t('settings.identityPromptPlaceholder')}
        aria-invalid={tooLong || undefined}
        className="max-h-60 min-h-20 text-sm"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground" role="status">
          {tooLong
            ? t('settings.identityPromptTooLong', { max: MAX_IDENTITY_PROMPT_LENGTH })
            : state === 'saved'
              ? t('settings.identityPromptSaved')
              : state === 'error'
                ? t('settings.identityPromptError')
                : saved
                  ? t('settings.identityPromptActive')
                  : t('settings.identityPromptOff')}
        </span>
        <div className="flex gap-2">
          {saved && (
            <Button size="sm" variant="ghost" disabled={state === 'saving'} onClick={() => save('')}>
              {t('settings.identityPromptClear')}
            </Button>
          )}
          <Button size="sm" disabled={!dirty || tooLong || state === 'saving'} onClick={() => save(draft)}>
            {t('settings.identityPromptSave')}
          </Button>
        </div>
      </div>
    </div>
  )
}
