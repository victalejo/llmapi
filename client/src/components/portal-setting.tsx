import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'

// Public portal text (Settings → General). The portal lives at /portal: a
// landing page with the brand models and a "my account" area where each
// client sees its usage and limits with its own API key. Plain text; a blank
// line starts a new paragraph. An empty title or tagline uses the default.

export interface PortalSettings {
  title: string
  tagline: string
  plans: string
  contact: string
}

const EMPTY: PortalSettings = { title: '', tagline: '', plans: '', contact: '' }

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

export function PortalSetting({ open }: { open: boolean }) {
  const { t } = useI18n()
  const [saved, setSaved] = useState<PortalSettings>(EMPTY)
  const [draft, setDraft] = useState<PortalSettings>(EMPTY)
  const [state, setState] = useState<SaveState>('idle')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    apiFetch<PortalSettings>('/api/settings/portal')
      .then(res => {
        if (cancelled || typeof res.title !== 'string') return
        setSaved(res)
        setDraft(res)
      })
      .catch(() => { /* keep empty when offline/test env */ })
    return () => { cancelled = true }
  }, [open])

  function save() {
    setState('saving')
    apiFetch<PortalSettings>('/api/settings/portal', { method: 'PUT', body: JSON.stringify(draft) })
      .then(res => { setSaved(res); setDraft(res); setState('saved') })
      .catch(() => setState('error'))
  }

  const set = (field: keyof PortalSettings, value: string) => {
    setDraft(current => ({ ...current, [field]: value }))
    setState('idle')
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)

  return (
    <div className="space-y-2">
      <Input aria-label={t('settings.portalTitle')} placeholder={t('settings.portalTitle')} value={draft.title} maxLength={80} onChange={e => set('title', e.target.value)} />
      <Input aria-label={t('settings.portalTagline')} placeholder={t('settings.portalTagline')} value={draft.tagline} maxLength={300} onChange={e => set('tagline', e.target.value)} />
      <Textarea aria-label={t('settings.portalPlans')} placeholder={t('settings.portalPlansPlaceholder')} value={draft.plans} maxLength={4000} rows={4} onChange={e => set('plans', e.target.value)} />
      <Textarea aria-label={t('settings.portalContact')} placeholder={t('settings.portalContactPlaceholder')} value={draft.contact} maxLength={300} rows={2} onChange={e => set('contact', e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!dirty || state === 'saving'} onClick={save}>{t('settings.identityPromptSave')}</Button>
        <a href="/portal" target="_blank" rel="noreferrer noopener" className={buttonVariants({ size: 'sm', variant: 'outline' })}>
          <ExternalLink className="size-3.5" /> {t('settings.portalOpen')}
        </a>
      </div>
      <p className="text-xs text-muted-foreground" role="status">
        {state === 'saved' ? t('settings.identityPromptSaved') : state === 'error' ? t('settings.identityPromptError') : t('settings.portalStatus')}
      </p>
    </div>
  )
}
