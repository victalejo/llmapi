import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { copyText } from '@/lib/clipboard'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { ConfirmButton } from '@/components/confirm-button'
import { ChevronRight, Gauge, RotateCw, Trash2 } from 'lucide-react'
import { ClientKeyLimitsEditor } from './client-key-limits-editor'
import { hasLimits, type ClientKeyLimits, type ClientKeyUsage } from './client-key-limits'
import { useI18n } from '@/i18n'

interface ClientProfile {
  id: number
  name: string
  maskedKey: string
  systemPrompt: string | null
  enabled: boolean
  limits?: ClientKeyLimits
  usage?: ClientKeyUsage
  expired?: boolean
}

type ProfileWithKey = ClientProfile & { key: string }

// Per-client API keys with an optional server-enforced system prompt (#411),
// shown under the unified-key card. Each key's usage is measured separately
// (see api-key-usage-section.tsx).
export function ClientProfilesSection() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  // Open by default: creating several keys is a first-class flow in this install.
  const [open, setOpen] = useState(true)
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  // The freshly minted key (create/rotate) — shown once, never fetchable again.
  const [newKey, setNewKey] = useState<{ id: number; key: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [editingLimits, setEditingLimits] = useState<number | null>(null)

  const { data: profiles = [] } = useQuery<ClientProfile[]>({
    queryKey: ['client-profiles'],
    queryFn: () => apiFetch('/api/client-profiles'),
    enabled: open,
  })

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['client-profiles'] })
    void queryClient.invalidateQueries({ queryKey: ['api-key-usage'] })
  }

  const create = useMutation({
    mutationFn: () => apiFetch<ProfileWithKey>('/api/client-profiles', {
      method: 'POST',
      body: JSON.stringify({ name: name.trim(), systemPrompt: prompt.trim() || null }),
    }),
    onSuccess: (created) => {
      setName('')
      setPrompt('')
      setNewKey({ id: created.id, key: created.key })
      invalidate()
    },
  })

  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: number; enabled?: boolean } & Partial<ClientKeyLimits>) =>
      apiFetch(`/api/client-profiles/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: (_data, vars) => {
      if (vars.dailyRequestCap !== undefined) {
        setEditingLimits(null)
        toast.success(t('keys.limits.saved'))
      }
      invalidate()
    },
  })

  const rotate = useMutation({
    mutationFn: (id: number) =>
      apiFetch<ProfileWithKey>(`/api/client-profiles/${id}/rotate`, { method: 'POST' }),
    onSuccess: (rotated) => {
      setNewKey({ id: rotated.id, key: rotated.key })
      invalidate()
    },
  })

  const remove = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/client-profiles/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      setNewKey(current => (current?.id === id ? null : current))
      invalidate()
    },
  })

  async function copyNewKey() {
    if (!newKey || !await copyText(newKey.key)) {
      toast.error(t('common.copyFailed'))
      return
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <section className="rounded-3xl border bg-card">
      <button
        type="button"
        className="flex w-full items-center gap-2 p-5 text-start"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} />
        <div>
          <h2 className="text-sm font-medium">{t('keys.cpTitle')}</h2>
          <p className="text-xs text-muted-foreground mt-0.5">{t('keys.cpDesc')}</p>
        </div>
      </button>

      {open && (
        <div className="px-5 pb-5 space-y-4">
          {newKey && (
            <div className="rounded-lg border border-primary/40 bg-primary/5 px-3 py-2.5 space-y-1.5">
              <p className="text-xs text-muted-foreground">{t('keys.cpKeyOnce')}</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 font-mono text-xs bg-muted px-3 py-2 rounded-lg select-all truncate">{newKey.key}</code>
                <Button variant="outline" size="sm" onClick={() => void copyNewKey()}>
                  {copied ? t('common.copied') : t('common.copy')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setNewKey(null)}>
                  {t('common.dismiss')}
                </Button>
              </div>
            </div>
          )}

          {profiles.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('keys.cpEmpty')}</p>
          ) : (
            <ul className="divide-y">
              {profiles.map(p => (
                <li key={p.id} className="py-2">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium truncate">{p.name}</span>
                        <code className="font-mono text-[11px] text-muted-foreground">{p.maskedKey}</code>
                        {p.expired && (
                          <span className="rounded-full border border-destructive/50 px-1.5 text-[10px] text-destructive">{t('keys.limits.expired')}</span>
                        )}
                      </div>
                      {p.systemPrompt && (
                        <p className="text-[11px] text-muted-foreground truncate mt-0.5">{p.systemPrompt}</p>
                      )}
                      {hasLimits(p.limits) && <LimitsSummary limits={p.limits!} usage={p.usage} />}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-expanded={editingLimits === p.id}
                      title={t('keys.limits.edit')}
                      aria-label={t('keys.limits.edit')}
                      onClick={() => setEditingLimits(editingLimits === p.id ? null : p.id)}
                    >
                      <Gauge className="size-3.5" />
                    </Button>
                    <Switch
                      size="sm"
                      checked={p.enabled}
                      onCheckedChange={(enabled) => update.mutate({ id: p.id, enabled })}
                      aria-label={t('keys.cpEnabledAria')}
                    />
                    <ConfirmButton
                      onConfirm={() => rotate.mutate(p.id)}
                      size="icon-xs"
                      armedSize="xs"
                      confirmLabel={t('keys.cpRotate')}
                      title={t('keys.cpRotate')}
                      aria-label={t('keys.cpRotate')}
                    >
                      <RotateCw className="size-3.5" />
                    </ConfirmButton>
                    <ConfirmButton
                      onConfirm={() => remove.mutate(p.id)}
                      size="icon-xs"
                      armedSize="xs"
                      armedClassName="text-destructive"
                      title={t('common.delete')}
                      aria-label={t('common.delete')}
                    >
                      <Trash2 className="size-3.5" />
                    </ConfirmButton>
                  </div>
                  {editingLimits === p.id && (
                    <ClientKeyLimitsEditor
                      limits={p.limits}
                      usage={p.usage}
                      saving={update.isPending}
                      onSave={(limits) => update.mutate({ id: p.id, ...limits })}
                      onCancel={() => setEditingLimits(null)}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}

          <form
            className="space-y-2 border-t pt-4"
            onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate() }}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('keys.cpNamePlaceholder')}
              aria-label={t('keys.cpNameLabel')}
              maxLength={100}
            />
            <Textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={t('keys.cpPromptPlaceholder')}
              aria-label={t('keys.cpPromptLabel')}
              rows={3}
            />
            <Button type="submit" size="sm" disabled={!name.trim() || create.isPending}>
              {t('keys.cpCreate')}
            </Button>
          </form>
        </div>
      )}
    </section>
  )
}

// One line under a key: what limits it carries and how much of them is used.
function LimitsSummary({ limits, usage }: { limits: ClientKeyLimits; usage?: ClientKeyUsage }) {
  const { t } = useI18n()
  const fmt = new Intl.NumberFormat()
  const parts: string[] = []
  const used = (n: number | undefined, cap: number) => `${fmt.format(n ?? 0)}/${fmt.format(cap)}`
  if (limits.dailyRequestCap > 0) parts.push(t('keys.limits.sumDailyRequests', { value: used(usage?.today.requests, limits.dailyRequestCap) }))
  if (limits.dailyTokenCap > 0) parts.push(t('keys.limits.sumDailyTokens', { value: used(usage?.today.tokens, limits.dailyTokenCap) }))
  if (limits.monthlyRequestCap > 0) parts.push(t('keys.limits.sumMonthlyRequests', { value: used(usage?.month.requests, limits.monthlyRequestCap) }))
  if (limits.monthlyTokenCap > 0) parts.push(t('keys.limits.sumMonthlyTokens', { value: used(usage?.month.tokens, limits.monthlyTokenCap) }))
  if (limits.expiresAt) parts.push(t('keys.limits.sumExpires', { date: new Date(limits.expiresAt).toLocaleDateString() }))
  if (limits.allowedModels.length > 0) parts.push(t('keys.limits.sumModels', { models: limits.allowedModels.join(', ') }))
  return <p className="mt-0.5 text-[11px] text-muted-foreground">{parts.join(' · ')}</p>
}
