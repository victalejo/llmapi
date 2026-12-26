import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, Loader2, Pencil, Play, Plus, RefreshCw, Send, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogPopup, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { ChatApiError, chatApi, type ChatModel, type ChatTask, type TaskInput, type TaskSchedule, type WebhookTest } from './chat-api'
import { S } from './chat-strings'
import {
  browserTimeZone,
  DAY_LETTERS,
  DAY_NAMES,
  describeSchedule,
  formatWhen,
  frequencyOf,
  scheduleFrom,
  todayInput,
  WEEK_ORDER,
  type Frequency,
} from './task-schedule'

// Scheduled tasks: instructions the assistant answers on a schedule. Each run
// is a new chat (and an optional signed webhook delivery).

const POLL_MS = 3000

interface ChatTasksProps {
  apiKey: string
  models: ChatModel[]
  open: boolean
  onClose: () => void
  onUnauthorized: () => void
  /** A run finished: there is a new chat to list. */
  onRunFinished: () => void
  onOpenConversation: (id: number) => void
}

const labelClass = 'mb-1 block text-xs font-medium text-muted-foreground'
const selectClass = 'h-8 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

/** A one-off that already ran (as opposed to one paused by hand). */
const isFinished = (task: ChatTask) => task.schedule.kind === 'once' && !task.enabled && task.lastRunAt !== null && task.nextRunAt === null

const sameSchedule = (a: TaskSchedule, b: TaskSchedule) => JSON.stringify(a) === JSON.stringify(b)

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={copied ? S.copied : S.copy}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  )
}

interface FormProps {
  task: ChatTask | null
  models: ChatModel[]
  saving: boolean
  onSave: (input: TaskInput) => void
  onCancel: () => void
  onRotate: (task: ChatTask) => void
  onTest: (task: ChatTask) => Promise<WebhookTest | null>
}

function TaskForm({ task, models, saving, onSave, onCancel, onRotate, onTest }: FormProps) {
  const [name, setName] = useState(task?.name ?? '')
  const [prompt, setPrompt] = useState(task?.prompt ?? '')
  const [model, setModel] = useState<string | null>(task?.model ?? models[0]?.id ?? null)
  const [frequency, setFrequency] = useState<Frequency>(task ? frequencyOf(task.schedule) : 'daily')
  const [time, setTime] = useState(task?.schedule.time ?? '07:00')
  const [date, setDate] = useState(task?.schedule.kind === 'once' ? task.schedule.date : todayInput())
  const [days, setDays] = useState<number[]>(task?.schedule.kind === 'weekly' ? task.schedule.days : [1])
  const [timezone, setTimezone] = useState(task?.timezone ?? browserTimeZone())
  // A task saved by a key since regenerated may carry someone else's webhook:
  // it is not filled in, so keeping it means typing it again.
  const [webhookUrl, setWebhookUrl] = useState(task && !task.keyChanged ? (task.webhookUrl ?? '') : '')
  const [test, setTest] = useState<WebhookTest | 'sending' | null>(null)
  const savedHook = task?.webhookSecret && !task.keyChanged && task.webhookUrl === webhookUrl.trim() ? task : null
  const ready = name.trim() && prompt.trim() && time && (frequency !== 'once' || date) && (frequency !== 'weekly' || days.length > 0)

  const toggleDay = (day: number) => setDays(list => (list.includes(day) ? list.filter(d => d !== day) : [...list, day]))

  return (
    <form
      className="space-y-3"
      onSubmit={e => {
        e.preventDefault()
        if (!ready) return
        const schedule = scheduleFrom(frequency, time, date, days)
        onSave({
          name: name.trim(),
          prompt: prompt.trim(),
          model,
          schedule,
          timezone: timezone.trim(),
          webhookUrl: webhookUrl.trim() || null,
          // An edit keeps the switch, except a one-off given a new time, which runs then.
          enabled: !task || task.enabled || (schedule.kind === 'once' && (!sameSchedule(schedule, task.schedule) || timezone.trim() !== task.timezone)),
        })
      }}
    >
      <div>
        <label className={labelClass} htmlFor="task-name">{S.taskName}</label>
        <Input id="task-name" value={name} maxLength={120} placeholder={S.taskNamePlaceholder} onChange={e => setName(e.target.value)} autoFocus />
      </div>
      <div>
        <label className={labelClass} htmlFor="task-prompt">{S.taskPrompt}</label>
        <Textarea id="task-prompt" value={prompt} maxLength={8000} rows={4} placeholder={S.taskPromptPlaceholder} onChange={e => setPrompt(e.target.value)} className="max-h-60" />
      </div>
      {models.length > 1 && (
        <div>
          <label className={labelClass} htmlFor="task-model">{S.model}</label>
          <select id="task-model" className={selectClass} value={model ?? ''} onChange={e => setModel(e.target.value)}>
            {models.map(m => <option key={m.id} value={m.id}>{m.id}</option>)}
          </select>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass} htmlFor="task-frequency">{S.taskFrequency}</label>
          <select id="task-frequency" className={selectClass} value={frequency} onChange={e => setFrequency(e.target.value as Frequency)}>
            <option value="once">{S.frequencyOnce}</option>
            <option value="daily">{S.frequencyDaily}</option>
            <option value="weekdays">{S.frequencyWeekdays}</option>
            <option value="weekly">{S.frequencyWeekly}</option>
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="task-time">{S.taskTime}</label>
          <Input id="task-time" type="time" value={time} onChange={e => setTime(e.target.value)} required />
        </div>
      </div>
      {frequency === 'once' && (
        <div>
          <label className={labelClass} htmlFor="task-date">{S.taskDate}</label>
          <Input id="task-date" type="date" value={date} min={todayInput()} onChange={e => setDate(e.target.value)} required />
        </div>
      )}
      {frequency === 'weekly' && (
        <div>
          <span className={labelClass}>{S.taskDays}</span>
          <div className="flex gap-1">
            {WEEK_ORDER.map(day => (
              <button
                key={day}
                type="button"
                aria-pressed={days.includes(day)}
                aria-label={DAY_NAMES[day]}
                title={DAY_NAMES[day]}
                onClick={() => toggleDay(day)}
                className={cn(
                  'size-8 rounded-full border text-xs font-medium transition-colors',
                  days.includes(day) ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted',
                )}
              >
                {DAY_LETTERS[day]}
              </button>
            ))}
          </div>
        </div>
      )}
      <div>
        <label className={labelClass} htmlFor="task-timezone">{S.taskTimezone}</label>
        <Input id="task-timezone" value={timezone} maxLength={64} onChange={e => setTimezone(e.target.value)} />
      </div>
      <div className="rounded-xl border p-3">
        <label className={labelClass} htmlFor="task-webhook">{S.taskWebhook}</label>
        <Input id="task-webhook" type="url" value={webhookUrl} maxLength={2000} placeholder="https://…" onChange={e => { setWebhookUrl(e.target.value); setTest(null) }} />
        <p className="mt-1 text-xs text-muted-foreground">{S.taskWebhookHint}</p>
        {savedHook && (
          <div className="mt-3 space-y-2">
            <span className={labelClass}>{S.webhookSecret}</span>
            <div className="flex items-center gap-1 rounded-lg bg-muted px-2 py-1">
              <code className="min-w-0 flex-1 truncate text-xs">{savedHook.webhookSecret}</code>
              <CopyButton text={savedHook.webhookSecret!} />
            </div>
            <p className="text-xs text-muted-foreground">{S.webhookSecretHint}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => onRotate(savedHook)}>
                <RefreshCw /> {S.rotateSecret}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={test === 'sending'}
                onClick={() => {
                  setTest('sending')
                  void onTest(savedHook).then(setTest)
                }}
              >
                {test === 'sending' ? <Loader2 className="animate-spin" /> : <Send />} {S.testWebhook}
              </Button>
              {test && test !== 'sending' && (
                <span role="status" className={cn('text-xs', test.ok ? 'text-muted-foreground' : 'text-destructive')}>
                  {test.ok ? S.webhookTestOk(test.status) : test.error}
                </span>
              )}
            </div>
          </div>
        )}
        {task?.keyChanged && task.webhookUrl && (
          <p className="mt-1 text-xs text-destructive">{S.webhookKeyChanged(hostOf(task.webhookUrl))}</p>
        )}
        {webhookUrl.trim() && !savedHook && <p className="mt-1 text-xs text-muted-foreground">{S.webhookSecretAfterSave}</p>}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>{S.cancel}</Button>
        <Button type="submit" disabled={!ready || saving}>{S.save}</Button>
      </div>
    </form>
  )
}

interface RowProps {
  task: ChatTask
  onToggle: (task: ChatTask, enabled: boolean) => void
  onRun: (task: ChatTask) => void
  onEdit: (task: ChatTask) => void
  onDelete: (task: ChatTask) => void
  onOpen: (conversationId: number) => void
}

function TaskRow({ task, onToggle, onRun, onEdit, onDelete, onOpen }: RowProps) {
  const [confirming, setConfirming] = useState(false)
  const state = task.running
    ? S.running
    : !task.enabled
      ? (isFinished(task) ? S.finished : S.paused)
      : task.nextRunAt ? S.nextRun(formatWhen(task.nextRunAt)) : ''

  return (
    <li className="space-y-1 px-3 py-2.5 text-sm">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium" title={task.name}>{task.name}</span>
        <Switch size="sm" checked={task.enabled} aria-label={S.enableTask} onCheckedChange={checked => onToggle(task, checked)} />
      </div>
      <p className="text-xs text-muted-foreground">
        {describeSchedule(task.schedule)}
        {state && <> · <span className={cn(task.running && 'text-foreground')}>{state}</span></>}
        {task.webhookUrl && <> · {S.webhookTo(hostOf(task.webhookUrl))}</>}
      </p>
      {task.lastRunAt !== null && !task.running && (
        <p className={cn('text-xs', task.lastStatus === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
          {task.lastStatus === 'failed'
            ? `${S.lastRunFailed(formatWhen(task.lastRunAt))}${task.lastError ? `: ${task.lastError}` : ''}`
            : S.lastRunOk(formatWhen(task.lastRunAt))}
          {task.webhookUrl && task.lastWebhookStatus && (
            <span className={cn(task.lastWebhookStatus === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
              {' · '}{task.lastWebhookStatus === 'ok' ? S.webhookOk : task.lastWebhookError ?? S.webhookFailed}
            </span>
          )}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {task.lastConversationId !== null && !task.running && (
          <Button size="xs" variant="outline" onClick={() => onOpen(task.lastConversationId!)}>{S.viewResult}</Button>
        )}
        <Button size="xs" variant="ghost" disabled={task.running} onClick={() => onRun(task)}>
          {task.running ? <Loader2 className="animate-spin" /> : <Play />} {S.runNow}
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label={S.editTask} onClick={() => onEdit(task)}>
          <Pencil />
        </Button>
        {confirming ? (
          <span className="flex items-center gap-1 text-xs">
            <span className="text-muted-foreground">{S.deleteTaskConfirm}</span>
            <Button size="xs" variant="destructive" onClick={() => onDelete(task)}>{S.yes}</Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>{S.no}</Button>
          </span>
        ) : (
          <Button size="icon-xs" variant="ghost" aria-label={S.delete} onClick={() => setConfirming(true)}>
            <Trash2 />
          </Button>
        )}
      </div>
    </li>
  )
}

export function ChatTasks({ apiKey, models, open, onClose, onUnauthorized, onRunFinished, onOpenConversation }: ChatTasksProps) {
  const [tasks, setTasks] = useState<ChatTask[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<ChatTask | 'new' | null>(null)
  const [saving, setSaving] = useState(false)
  const runningRef = useRef<Set<number>>(new Set())

  const fail = useCallback((err: unknown) => {
    if (err instanceof ChatApiError && err.status === 401) onUnauthorized()
    else setError(err instanceof Error ? err.message : S.loadError)
  }, [onUnauthorized])

  // Notices runs that ended since the last look: their chats are new.
  const track = useCallback((list: ChatTask[]) => {
    const now = new Set(list.filter(t => t.running).map(t => t.id))
    const ended = [...runningRef.current].some(id => !now.has(id))
    runningRef.current = now
    if (ended) onRunFinished()
  }, [onRunFinished])

  useEffect(() => { if (tasks) track(tasks) }, [tasks, track])

  const load = useCallback(async () => {
    try {
      setTasks((await chatApi.tasks(apiKey)).tasks)
      setError(null)
    } catch (err) {
      fail(err)
    }
  }, [apiKey, fail])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    chatApi.tasks(apiKey)
      .then(res => { if (!cancelled) { setTasks(res.tasks); setError(null) } })
      .catch(err => { if (!cancelled) fail(err) })
    return () => { cancelled = true }
  }, [apiKey, fail, open])

  const anyRunning = tasks?.some(t => t.running) ?? false
  useEffect(() => {
    if (!open || !anyRunning) return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [anyRunning, load, open])

  const replace = (task: ChatTask) => {
    setTasks(list => (list?.some(t => t.id === task.id) ? list.map(t => (t.id === task.id ? task : t)) : [...(list ?? []), task]))
  }

  const act = async (fn: () => Promise<ChatTask>) => {
    try {
      const task = await fn()
      setError(null)
      replace(task)
      return task
    } catch (err) {
      fail(err)
      return null
    }
  }

  const save = async (input: TaskInput) => {
    setSaving(true)
    const current = editing !== 'new' ? editing : null
    const saved = await act(() => (current ? chatApi.updateTask(apiKey, current.id, input) : chatApi.createTask(apiKey, input)))
    setSaving(false)
    if (!saved) return
    // A new webhook's secret shows in the form: stay there so it can be copied.
    setEditing(saved.webhookSecret && saved.webhookSecret !== current?.webhookSecret ? saved : null)
  }

  const remove = async (task: ChatTask) => {
    try {
      await chatApi.removeTask(apiKey, task.id)
      setTasks(list => list?.filter(t => t.id !== task.id) ?? null)
    } catch (err) {
      fail(err)
    }
  }

  const test = async (task: ChatTask): Promise<WebhookTest | null> => {
    try {
      return await chatApi.testWebhook(apiKey, task.id)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : S.loadError }
    }
  }

  const close = () => {
    setEditing(null)
    setError(null)
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) close() }}>
      <DialogPopup maxWidth="max-w-xl">
        <div className="mb-3 flex items-start justify-between gap-4">
          <div className="flex items-start gap-1">
            {editing && (
              <Button size="icon-xs" variant="ghost" aria-label={S.back} className="mt-0.5" onClick={() => setEditing(null)}>
                <ArrowLeft />
              </Button>
            )}
            <div>
              <DialogTitle>{editing === 'new' ? S.newTask : editing ? S.editTask : S.tasksTitle}</DialogTitle>
              {!editing && <p className="mt-1 text-sm text-muted-foreground">{S.tasksHint}</p>}
            </div>
          </div>
          <DialogClose
            aria-label={S.close}
            className="-mr-1 rounded-lg p-1 text-muted-foreground/70 transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <X className="size-4" />
          </DialogClose>
        </div>
        {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
        {editing ? (
          <TaskForm
            key={editing === 'new' ? 'new' : editing.id}
            task={editing === 'new' ? null : editing}
            models={models}
            saving={saving}
            onSave={input => void save(input)}
            onCancel={() => setEditing(null)}
            onRotate={task => void act(() => chatApi.updateTask(apiKey, task.id, { rotateSecret: true })).then(t => { if (t) setEditing(t) })}
            onTest={test}
          />
        ) : (
          <>
            {tasks === null && !error && <p className="text-sm text-muted-foreground">{S.loading}</p>}
            {tasks?.length === 0 && <p className="text-sm text-muted-foreground">{S.tasksEmpty}</p>}
            {tasks && tasks.length > 0 && (
              <ul className="divide-y rounded-xl border">
                {tasks.map(task => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    onToggle={(t, enabled) => void act(() => chatApi.updateTask(apiKey, t.id, { enabled }))}
                    onRun={t => void act(() => chatApi.runTask(apiKey, t.id))}
                    onEdit={t => setEditing(t)}
                    onDelete={t => void remove(t)}
                    onOpen={id => { close(); onOpenConversation(id) }}
                  />
                ))}
              </ul>
            )}
            {tasks && (
              <div className="mt-3 flex justify-end">
                <Button size="sm" onClick={() => setEditing('new')}>
                  <Plus /> {S.newTask}
                </Button>
              </div>
            )}
          </>
        )}
      </DialogPopup>
    </Dialog>
  )
}
