import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'
import {
  CAP_FIELDS,
  formToLimits,
  limitsToForm,
  parseModelList,
  toggleModel,
  type CapField,
  type ClientKeyLimits,
  type ClientKeyUsage,
  type LimitsForm,
} from './client-key-limits'

interface BrandModelsResponse {
  models: Array<{ id: string; target: string; description: string }>
}

const CAP_LABELS: Record<CapField, string> = {
  dailyRequestCap: 'keys.limits.dailyRequests',
  dailyTokenCap: 'keys.limits.dailyTokens',
  monthlyRequestCap: 'keys.limits.monthlyRequests',
  monthlyTokenCap: 'keys.limits.monthlyTokens',
}

const USAGE_OF: Record<CapField, (u: ClientKeyUsage) => number> = {
  dailyRequestCap: u => u.today.requests,
  dailyTokenCap: u => u.today.tokens,
  monthlyRequestCap: u => u.month.requests,
  monthlyTokenCap: u => u.month.tokens,
}

interface Props {
  limits: ClientKeyLimits | undefined
  usage: ClientKeyUsage | undefined
  saving: boolean
  onSave: (limits: ClientKeyLimits) => void
  onCancel: () => void
}

// Inline editor for one client key's limits, under its row in the key list.
export function ClientKeyLimitsEditor({ limits, usage, saving, onSave, onCancel }: Props) {
  const { t } = useI18n()
  const [form, setForm] = useState<LimitsForm>(() => limitsToForm(limits))
  const [invalid, setInvalid] = useState<keyof LimitsForm | null>(null)
  const { data: brand } = useQuery<BrandModelsResponse>({
    queryKey: ['brand-models'],
    queryFn: () => apiFetch('/api/settings/brand-models'),
  })
  const brandIds = brand?.models.map(m => m.id) ?? []
  const selected = new Set(parseModelList(form.allowedModels).map(m => m.toLowerCase()))
  const fmt = new Intl.NumberFormat()

  const set = (field: keyof LimitsForm, value: string) => {
    setForm(current => ({ ...current, [field]: value }))
    if (invalid === field) setInvalid(null)
  }

  const submit = () => {
    const result = formToLimits(form)
    if (!result.ok) {
      setInvalid(result.field)
      return
    }
    onSave(result.limits)
  }

  return (
    <form
      className="mt-2 space-y-3 rounded-xl border bg-muted/30 p-3"
      onSubmit={(e) => { e.preventDefault(); submit() }}
    >
      <p className="text-[11px] text-muted-foreground">{t('keys.limits.hint')}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {CAP_FIELDS.map(field => (
          <label key={field} className="space-y-1 text-xs">
            <span className="flex justify-between gap-2">
              <span>{t(CAP_LABELS[field])}</span>
              {usage && (
                <span className="text-muted-foreground tabular-nums">
                  {t('keys.limits.used', { count: fmt.format(USAGE_OF[field](usage)) })}
                </span>
              )}
            </span>
            <Input
              inputMode="numeric"
              value={form[field]}
              onChange={(e) => set(field, e.target.value)}
              placeholder={t('keys.limits.unlimited')}
              aria-invalid={invalid === field}
            />
          </label>
        ))}
        <label className="space-y-1 text-xs">
          <span>{t('keys.limits.expiresOn')}</span>
          <Input
            type="date"
            value={form.expiresOn}
            onChange={(e) => set('expiresOn', e.target.value)}
            aria-invalid={invalid === 'expiresOn'}
          />
        </label>
      </div>
      <label className="block space-y-1 text-xs">
        <span>{t('keys.limits.allowedModels')}</span>
        <Input
          value={form.allowedModels}
          onChange={(e) => set('allowedModels', e.target.value)}
          placeholder={t('keys.limits.anyModel')}
        />
      </label>
      {brandIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {brandIds.map(id => (
            <button
              key={id}
              type="button"
              aria-pressed={selected.has(id.toLowerCase())}
              className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${selected.has(id.toLowerCase()) ? 'border-primary bg-primary/10 text-foreground' : 'text-muted-foreground'}`}
              onClick={() => set('allowedModels', toggleModel(form.allowedModels, id))}
            >
              {id}
            </button>
          ))}
        </div>
      )}
      {invalid && <p role="alert" className="text-xs text-destructive">{t('keys.limits.invalid')}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>{t('common.save')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  )
}
