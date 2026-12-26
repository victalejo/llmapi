import { describe, expect, it } from 'vitest'
import { describeSchedule, frequencyOf, scheduleFrom } from './task-schedule'

describe('task schedule', () => {
  it('reads every frequency in Spanish', () => {
    expect(describeSchedule({ kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '07:00' })).toBe('Cada día a las 07:00')
    expect(describeSchedule({ kind: 'weekly', days: [1, 2, 3, 4, 5], time: '08:15' })).toBe('De lunes a viernes a las 08:15')
    expect(describeSchedule({ kind: 'weekly', days: [1], time: '09:00' })).toBe('Cada lunes a las 09:00')
    expect(describeSchedule({ kind: 'weekly', days: [0, 1, 4], time: '18:30' })).toBe('Lunes, jueves y domingo a las 18:30')
    expect(describeSchedule({ kind: 'once', date: '2026-12-31', time: '09:00' })).toMatch(/^El 31 dic\.? 2026 a las 09:00$/)
  })

  it('round-trips the form', () => {
    for (const frequency of ['once', 'daily', 'weekdays', 'weekly'] as const) {
      const schedule = scheduleFrom(frequency, '07:00', '2026-12-31', [2, 6])
      expect(frequencyOf(schedule)).toBe(frequency)
    }
    expect(scheduleFrom('weekly', '07:00', '', [6, 2])).toEqual({ kind: 'weekly', days: [2, 6], time: '07:00' })
  })
})
