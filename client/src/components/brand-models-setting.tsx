import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'
import {
  firstInvalidRow,
  MAX_BRAND_MODELS,
  MAX_BRAND_SYSTEM_PROMPT_LENGTH,
  TARGET_SUGGESTIONS,
  toSavedBrandModel,
  type BrandModel,
} from '@/lib/brand-models'

// Brand models (Settings → General): the model ids published under the public
// name. Each routes to a target the router understands: auto, auto:fast,
// auto:smart, auto:<profile> or a catalog model id. Only active while a public
// model name is set.

interface BrandModelsResponse {
  models: BrandModel[]
  custom: boolean
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

export function BrandModelsSetting({ open }: { open: boolean }) {
  const { t } = useI18n()
  const [rows, setRows] = useState<BrandModel[]>([])
  const [savedJson, setSavedJson] = useState('[]')
  const [custom, setCustom] = useState(false)
  const [state, setState] = useState<SaveState>('idle')

  const apply = (res: BrandModelsResponse) => {
    setRows(res.models)
    setSavedJson(JSON.stringify(res.models))
    setCustom(res.custom)
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    apiFetch<BrandModelsResponse>('/api/settings/brand-models')
      .then(res => { if (!cancelled && Array.isArray(res.models)) apply(res) })
      .catch(() => { /* keep empty when offline/test env */ })
    return () => { cancelled = true }
  }, [open])

  function request(method: 'PUT' | 'DELETE') {
    setState('saving')
    apiFetch<BrandModelsResponse>('/api/settings/brand-models', {
      method,
      body: method === 'PUT' ? JSON.stringify({ models: rows.map(toSavedBrandModel) }) : undefined,
    })
      .then(res => { apply(res); setState('saved') })
      .catch(() => setState('error'))
  }

  const update = (index: number, field: keyof BrandModel, value: string) => {
    setRows(current => current.map((row, i) => (i === index ? { ...row, [field]: value } : row)))
    setState('idle')
  }

  const invalidRow = firstInvalidRow(rows)
  const dirty = JSON.stringify(rows) !== savedJson

  return (
    <div className="space-y-2">
      <datalist id="brand-model-targets">
        {TARGET_SUGGESTIONS.map(target => <option key={target} value={target} />)}
      </datalist>
      {rows.length === 0 && <p className="text-xs text-muted-foreground">{t('settings.brandModelsEmpty')}</p>}
      {rows.map((row, index) => (
        <div key={index} className="grid gap-1.5 rounded-xl border p-2 sm:grid-cols-[1fr_1fr_auto]">
          <Input
            aria-label={t('settings.brandModelsId')}
            value={row.id}
            onChange={e => update(index, 'id', e.target.value)}
            placeholder={t('settings.brandModelsId')}
            aria-invalid={invalidRow === index || undefined}
            className="font-mono text-xs"
          />
          <Input
            aria-label={t('settings.brandModelsTarget')}
            value={row.target}
            onChange={e => update(index, 'target', e.target.value)}
            placeholder="auto:fast"
            list="brand-model-targets"
            className="font-mono text-xs"
          />
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('common.delete')}
            title={t('common.delete')}
            onClick={() => { setRows(current => current.filter((_, i) => i !== index)); setState('idle') }}
          >
            <Trash2 className="size-3.5" />
          </Button>
          <Input
            aria-label={t('settings.brandModelsDescription')}
            value={row.description}
            onChange={e => update(index, 'description', e.target.value)}
            placeholder={t('settings.brandModelsDescription')}
            className="text-xs sm:col-span-3"
            maxLength={300}
          />
          <Textarea
            aria-label={t('settings.brandModelsPersona')}
            value={row.systemPrompt ?? ''}
            onChange={e => update(index, 'systemPrompt', e.target.value)}
            placeholder={t('settings.brandModelsPersona')}
            className="min-h-10 text-xs sm:col-span-3"
            maxLength={MAX_BRAND_SYSTEM_PROMPT_LENGTH}
          />
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={rows.length >= MAX_BRAND_MODELS}
          onClick={() => { setRows(current => [...current, { id: '', target: 'auto', description: '' }]); setState('idle') }}
        >
          <Plus className="size-3.5" /> {t('settings.brandModelsAdd')}
        </Button>
        <Button size="sm" disabled={!dirty || invalidRow !== -1 || state === 'saving'} onClick={() => request('PUT')}>
          {t('settings.identityPromptSave')}
        </Button>
        {custom && (
          <Button size="sm" variant="ghost" disabled={state === 'saving'} onClick={() => request('DELETE')}>
            {t('settings.brandModelsReset')}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground" role="status">
        {invalidRow !== -1
          ? t('settings.brandModelsInvalid')
          : state === 'saved'
            ? t('settings.identityPromptSaved')
            : state === 'error'
              ? t('settings.identityPromptError')
              : custom ? t('settings.brandModelsCustom') : t('settings.brandModelsDefaults')}
      </p>
    </div>
  )
}
