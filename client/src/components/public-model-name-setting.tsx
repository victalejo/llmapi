import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'

// Public model name (Settings → General): when set, API responses name this
// model instead of the real upstream model and provider. Empty turns it off.

export const PUBLIC_MODEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/ -]{0,79}$/

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

export function PublicModelNameSetting({ open }: { open: boolean }) {
  const { t } = useI18n()
  const [saved, setSaved] = useState('')
  const [draft, setDraft] = useState('')
  const [state, setState] = useState<SaveState>('idle')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    apiFetch<{ name: string }>('/api/settings/public-model-name')
      .then(res => {
        if (cancelled || typeof res.name !== 'string') return
        setSaved(res.name)
        setDraft(res.name)
      })
      .catch(() => { /* keep empty when offline/test env */ })
    return () => { cancelled = true }
  }, [open])

  function save(name: string) {
    setState('saving')
    apiFetch<{ name: string }>('/api/settings/public-model-name', {
      method: 'PUT',
      body: JSON.stringify({ name }),
    })
      .then(res => {
        setSaved(res.name)
        setDraft(res.name)
        setState('saved')
      })
      .catch(() => setState('error'))
  }

  const value = draft.trim()
  const invalid = value !== '' && !PUBLIC_MODEL_NAME_PATTERN.test(value)
  const dirty = value !== saved

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Input
          aria-label={t('settings.publicModelName')}
          value={draft}
          onChange={e => { setDraft(e.target.value); setState('idle') }}
          placeholder={t('settings.publicModelNamePlaceholder')}
          aria-invalid={invalid || undefined}
          className="min-w-0 flex-1 sm:max-w-72"
        />
        <Button size="sm" disabled={!dirty || invalid || state === 'saving'} onClick={() => save(value)}>
          {t('settings.identityPromptSave')}
        </Button>
        {saved && (
          <Button size="sm" variant="ghost" disabled={state === 'saving'} onClick={() => save('')}>
            {t('settings.identityPromptClear')}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground" role="status">
        {invalid
          ? t('settings.publicModelNameInvalid')
          : state === 'saved'
            ? t('settings.identityPromptSaved')
            : state === 'error'
              ? t('settings.identityPromptError')
              : saved
                ? t('settings.publicModelNameActive', { name: saved })
                : t('settings.publicModelNameOff')}
      </p>
    </div>
  )
}
