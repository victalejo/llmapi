import type { TaskSchedule } from './chat-api'

// How a scheduled task's timing reads and is edited in the chat (Spanish).
// The form picks a frequency; every frequency but "once" is stored as a
// weekly schedule with its days (0 = Sunday).

export type Frequency = 'once' | 'daily' | 'weekdays' | 'weekly'

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]
const WORK_DAYS = [1, 2, 3, 4, 5]
/** Monday first, as calendars in Spanish show them. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]
export const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
export const DAY_LETTERS = ['D', 'L', 'M', 'X', 'J', 'V', 'S']

const sameDays = (a: number[], b: number[]) => a.length === b.length && a.every(d => b.includes(d))

export function frequencyOf(schedule: TaskSchedule): Frequency {
  if (schedule.kind === 'once') return 'once'
  if (sameDays(schedule.days, ALL_DAYS)) return 'daily'
  if (sameDays(schedule.days, WORK_DAYS)) return 'weekdays'
  return 'weekly'
}

/** The schedule the form describes. */
export function scheduleFrom(frequency: Frequency, time: string, date: string, days: number[]): TaskSchedule {
  switch (frequency) {
    case 'once': return { kind: 'once', date, time }
    case 'daily': return { kind: 'weekly', days: ALL_DAYS, time }
    case 'weekdays': return { kind: 'weekly', days: WORK_DAYS, time }
    case 'weekly': return { kind: 'weekly', days: [...days].sort((a, b) => a - b), time }
  }
}

function listOf(words: string[]): string {
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} y ${words.at(-1)}`
}

function dateLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(y, m - 1, d)))
}

/** "Cada día a las 07:00", "Lunes y jueves a las 18:30", "El 31 dic 2026 a las 09:00". */
export function describeSchedule(schedule: TaskSchedule): string {
  const at = `a las ${schedule.time}`
  if (schedule.kind === 'once') return `El ${dateLabel(schedule.date)} ${at}`
  switch (frequencyOf(schedule)) {
    case 'daily': return `Cada día ${at}`
    case 'weekdays': return `De lunes a viernes ${at}`
    default: {
      const days = WEEK_ORDER.filter(d => schedule.days.includes(d)).map(d => DAY_NAMES[d])
      if (days.length === 1) return `Cada ${days[0]} ${at}`
      const text = listOf(days)
      return `${text.charAt(0).toUpperCase()}${text.slice(1)} ${at}`
    }
  }
}

/** "lun 28 dic, 07:30": when a run happened or will, in the viewer's zone. */
export function formatWhen(ms: number): string {
  return new Intl.DateTimeFormat('es', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    .format(new Date(ms))
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** Today in the browser, as the date input wants it (YYYY-MM-DD). */
export function todayInput(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
