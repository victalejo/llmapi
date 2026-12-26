// When a /chat scheduled task runs. Schedules are wall-clock times in the
// task's IANA time zone ("every weekday at 07:30 in America/Bogota"), turned
// into epoch milliseconds here with Intl alone (no date library):
//
//   { kind: 'once', date: '2026-12-31', time: '09:00' }
//   { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '07:30' }   0 = Sunday
//
// A daily task is a weekly one with all seven days. Around a DST change a
// time that does not exist runs an hour later, and one that happens twice
// runs once.

export type TaskSchedule =
  | { kind: 'once'; date: string; time: string }
  | { kind: 'weekly'; days: number[]; time: string };

export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const MAX_TIMEZONE_LENGTH = 64;

const DAY_MS = 86_400_000;

/** The zone's canonical name ("america/bogota" → "America/Bogota"), or null when it is not one. */
export function canonicalTimeZone(tz: string): string | null {
  if (!tz || tz.length > MAX_TIMEZONE_LENGTH) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export const isValidTimeZone = (tz: string): boolean => canonicalTimeZone(tz) !== null;

/** A real calendar date (rejects 2026-02-30). */
export function isValidDate(date: string): boolean {
  if (!DATE_PATTERN.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

// Zones are stored canonical, so this stays small; the cap is a backstop.
const formatters = new Map<string, Intl.DateTimeFormat>();
const MAX_FORMATTERS = 100;

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    if (formatters.size >= MAX_FORMATTERS) formatters.clear();
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The wall clock in `tz` at instant `ms`. */
function wallClock(ms: number, tz: string): WallClock {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(tz).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour === 24 ? 0 : parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** How far `tz` is ahead of UTC at instant `ms`, in milliseconds. */
function offsetAt(ms: number, tz: string): number {
  const w = wallClock(ms, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock time in `tz` happens. */
export function zonedTimeToUtc(date: string, time: string, tz: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const offset = offsetAt(guess, tz);
  const a = guess - offset;
  const offsetThen = offsetAt(a, tz);
  if (offsetThen === offset) return a;
  // The offset changes between the guess and the answer (a DST switch).
  const b = guess - offsetThen;
  const shows = (ms: number) => {
    const w = wallClock(ms, tz);
    return w.hour === hh && w.minute === mm;
  };
  if (shows(a) && shows(b)) return Math.min(a, b);
  if (shows(a)) return a;
  if (shows(b)) return b;
  // The time does not exist that day: run once the clock has jumped past it.
  return Math.max(a, b);
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** The calendar date `days` after the wall-clock date of `ms` in `tz`, with its weekday. */
function localDate(ms: number, tz: string, days: number): { date: string; weekday: number } {
  const w = wallClock(ms, tz);
  const shifted = new Date(Date.UTC(w.year, w.month - 1, w.day) + days * DAY_MS);
  return {
    date: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    weekday: shifted.getUTCDay(),
  };
}

/** The first run strictly after `after`, or null when the schedule has none left. */
export function nextRunAfter(schedule: TaskSchedule, tz: string, after: number): number | null {
  if (schedule.kind === 'once') {
    const at = zonedTimeToUtc(schedule.date, schedule.time, tz);
    return at > after ? at : null;
  }
  if (schedule.days.length === 0) return null;
  // Today's time may still be ahead; a week later always has a run.
  for (let i = 0; i <= 7; i++) {
    const { date, weekday } = localDate(after, tz, i);
    if (!schedule.days.includes(weekday)) continue;
    const at = zonedTimeToUtc(date, schedule.time, tz);
    if (at > after) return at;
  }
  return null;
}

/** The schedule in a stable form: days sorted and unique. */
export function normalizeSchedule(schedule: TaskSchedule): TaskSchedule {
  if (schedule.kind === 'once') return { kind: 'once', date: schedule.date, time: schedule.time };
  return { kind: 'weekly', days: [...new Set(schedule.days)].sort((a, b) => a - b), time: schedule.time };
}

/** A stored schedule_json read back, or null when it is not a schedule. */
export function parseSchedule(raw: string): TaskSchedule | null {
  try {
    const value = JSON.parse(raw) as Partial<{ kind: string; date: string; time: string; days: number[] }>;
    if (value.kind === 'once' && typeof value.date === 'string' && typeof value.time === 'string') {
      return { kind: 'once', date: value.date, time: value.time };
    }
    if (value.kind === 'weekly' && Array.isArray(value.days) && typeof value.time === 'string') {
      return { kind: 'weekly', days: value.days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6), time: value.time };
    }
  } catch {
    // Fall through.
  }
  return null;
}

/** "26 dic 2026" in the task's zone, for the title of a run's conversation. */
export function runDateLabel(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('es', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(ms));
}
