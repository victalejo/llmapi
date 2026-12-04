import { describe, expect, it } from 'vitest'
import { formToLimits, hasLimits, limitsToForm, parseModelList, toggleModel } from './client-key-limits'

const EMPTY = { dailyRequestCap: '', dailyTokenCap: '', monthlyRequestCap: '', monthlyTokenCap: '', expiresOn: '', allowedModels: '' }

describe('client key limits form', () => {
  it('round-trips limits through the form', () => {
    const limits = { dailyRequestCap: 100, dailyTokenCap: 0, monthlyRequestCap: 0, monthlyTokenCap: 50000, expiresAt: '2030-01-01T23:59:59.000Z', allowedModels: ['a', 'b'] }
    const form = limitsToForm(limits)
    expect(form).toEqual({ ...EMPTY, dailyRequestCap: '100', monthlyTokenCap: '50000', expiresOn: '2030-01-01', allowedModels: 'a, b' })
    expect(formToLimits(form)).toEqual({ ok: true, limits })
  })

  it('treats empty fields as no limit and accepts thousands separators', () => {
    expect(formToLimits({ ...EMPTY, monthlyTokenCap: '1.000.000' })).toEqual({
      ok: true,
      limits: { dailyRequestCap: 0, dailyTokenCap: 0, monthlyRequestCap: 0, monthlyTokenCap: 1_000_000, expiresAt: null, allowedModels: [] },
    })
  })

  it('flags the first bad field', () => {
    expect(formToLimits({ ...EMPTY, dailyTokenCap: '-5' })).toEqual({ ok: false, field: 'dailyTokenCap' })
    expect(formToLimits({ ...EMPTY, monthlyRequestCap: '9999999999' })).toEqual({ ok: false, field: 'monthlyRequestCap' })
    expect(formToLimits({ ...EMPTY, expiresOn: '2030-13-45' })).toEqual({ ok: false, field: 'expiresOn' })
  })

  it('parses and toggles model lists without duplicates', () => {
    expect(parseModelList('a, b,\nA , ,c')).toEqual(['a', 'b', 'c'])
    expect(toggleModel('a, b', 'B')).toBe('a')
    expect(toggleModel('a', 'c')).toBe('a, c')
  })

  it('knows when a key carries limits', () => {
    expect(hasLimits(undefined)).toBe(false)
    expect(hasLimits({ dailyRequestCap: 0, dailyTokenCap: 0, monthlyRequestCap: 0, monthlyTokenCap: 0, expiresAt: null, allowedModels: [] })).toBe(false)
    expect(hasLimits({ dailyRequestCap: 0, dailyTokenCap: 0, monthlyRequestCap: 0, monthlyTokenCap: 0, expiresAt: null, allowedModels: ['x'] })).toBe(true)
  })
})
