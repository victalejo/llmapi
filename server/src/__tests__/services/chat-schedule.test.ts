import { describe, expect, it } from 'vitest';
import {
  isValidDate,
  isValidTimeZone,
  nextRunAfter,
  normalizeSchedule,
  parseSchedule,
  zonedTimeToUtc,
} from '../../services/chat-schedule.js';

// When a scheduled /chat task runs: wall-clock times in the task's zone.

const at = (iso: string) => Date.parse(iso);

describe('chat schedule', () => {
  it('reads a wall-clock time in a zone', () => {
    // Bogotá is UTC-5 all year.
    expect(zonedTimeToUtc('2026-12-26', '08:00', 'America/Bogota')).toBe(at('2026-12-26T13:00:00Z'));
    expect(zonedTimeToUtc('2026-07-01', '09:30', 'Europe/Madrid')).toBe(at('2026-07-01T07:30:00Z'));
    expect(zonedTimeToUtc('2026-01-15', '09:30', 'Europe/Madrid')).toBe(at('2026-01-15T08:30:00Z'));
  });

  it('runs a time that a DST jump skips once the clock has passed it', () => {
    // 2026-03-08 02:30 does not exist in New York: 03:30 EDT.
    expect(zonedTimeToUtc('2026-03-08', '02:30', 'America/New_York')).toBe(at('2026-03-08T07:30:00Z'));
    // 2026-03-29 02:30 does not exist in Madrid: 03:30 CEST.
    expect(zonedTimeToUtc('2026-03-29', '02:30', 'Europe/Madrid')).toBe(at('2026-03-29T01:30:00Z'));
  });

  it('finds the next weekly run, today included when its time is still ahead', () => {
    const weekdays = { kind: 'weekly' as const, days: [1, 2, 3, 4, 5], time: '07:30' };
    // Saturday 2026-12-26 10:00 in Bogotá → Monday 28th 07:30.
    expect(nextRunAfter(weekdays, 'America/Bogota', at('2026-12-26T15:00:00Z'))).toBe(at('2026-12-28T12:30:00Z'));
    // Monday 28th 07:00 → the same day at 07:30.
    expect(nextRunAfter(weekdays, 'America/Bogota', at('2026-12-28T12:00:00Z'))).toBe(at('2026-12-28T12:30:00Z'));
    // Exactly at the run: the next one, not the same.
    expect(nextRunAfter(weekdays, 'America/Bogota', at('2026-12-28T12:30:00Z'))).toBe(at('2026-12-29T12:30:00Z'));
  });

  it('uses the local date, not the UTC one', () => {
    // 2026-12-27 02:00Z is still Saturday the 26th in Bogotá (21:00).
    const sundays = { kind: 'weekly' as const, days: [0], time: '20:00' };
    expect(nextRunAfter(sundays, 'America/Bogota', at('2026-12-27T02:00:00Z'))).toBe(at('2026-12-28T01:00:00Z'));
  });

  it('runs a one-off once, and never when its time has passed', () => {
    const once = { kind: 'once' as const, date: '2026-12-31', time: '09:00' };
    expect(nextRunAfter(once, 'America/Bogota', at('2026-12-26T00:00:00Z'))).toBe(at('2026-12-31T14:00:00Z'));
    expect(nextRunAfter(once, 'America/Bogota', at('2026-12-31T14:00:00Z'))).toBeNull();
  });

  it('validates dates and zones', () => {
    expect(isValidDate('2026-02-28')).toBe(true);
    expect(isValidDate('2026-02-30')).toBe(false);
    expect(isValidDate('26-02-01')).toBe(false);
    expect(isValidTimeZone('America/Bogota')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('stores schedules in one form and reads them back', () => {
    const weekly = normalizeSchedule({ kind: 'weekly', days: [5, 1, 1, 3], time: '06:00' });
    expect(weekly).toEqual({ kind: 'weekly', days: [1, 3, 5], time: '06:00' });
    expect(parseSchedule(JSON.stringify(weekly))).toEqual(weekly);
    expect(parseSchedule('not json')).toBeNull();
    expect(parseSchedule('{"kind":"hourly"}')).toBeNull();
  });
});
