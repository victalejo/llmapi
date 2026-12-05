// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BrandModelsSetting } from './brand-models-setting'
import { firstInvalidRow } from '@/lib/brand-models'

const apiFetch = vi.fn()
vi.mock('@/lib/api', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }))

let root: Root
let container: HTMLDivElement
beforeAll(() => { (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true })
beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => { act(() => root.unmount()); container.remove(); apiFetch.mockReset() })

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const button = (label: string) =>
  [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined
const inputs = () => [...container.querySelectorAll('input')] as HTMLInputElement[]

function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const DEFAULTS = {
  custom: false,
  models: [
    { id: 'victalejo-v1', target: 'auto', description: 'Balanced' },
    { id: 'victalejo-v1-rapido', target: 'auto:fast', description: 'Fast' },
  ],
}

describe('firstInvalidRow', () => {
  it('finds bad ids, reserved ids, missing targets and duplicates', () => {
    const ok = { id: 'vic', target: 'auto', description: '' }
    expect(firstInvalidRow([ok])).toBe(-1)
    expect(firstInvalidRow([ok, { ...ok, id: 'has space' }])).toBe(1)
    expect(firstInvalidRow([{ ...ok, id: 'auto:x' }])).toBe(0)
    expect(firstInvalidRow([{ ...ok, target: ' ' }])).toBe(0)
    expect(firstInvalidRow([ok, { ...ok, id: 'VIC' }])).toBe(1)
  })
})

describe('BrandModelsSetting', () => {
  it('loads the defaults and saves an added model', async () => {
    apiFetch.mockResolvedValueOnce(DEFAULTS)
    act(() => root.render(<BrandModelsSetting open />))
    await flush()
    expect(inputs().map(i => i.value)).toContain('victalejo-v1-rapido')
    expect(container.textContent).toContain('settings.brandModelsDefaults')
    expect(button('settings.identityPromptSave')!.disabled).toBe(true)

    act(() => button('settings.brandModelsAdd')!.click())
    const fresh = inputs().slice(-3)
    type(fresh[0], 'victalejo-v1-codigo')
    type(fresh[1], 'auto:smart')

    const saved = { custom: true, models: [...DEFAULTS.models, { id: 'victalejo-v1-codigo', target: 'auto:smart', description: '' }] }
    apiFetch.mockResolvedValueOnce(saved)
    act(() => button('settings.identityPromptSave')!.click())
    await flush()
    expect(apiFetch).toHaveBeenLastCalledWith('/api/settings/brand-models', {
      method: 'PUT',
      body: JSON.stringify({ models: saved.models }),
    })
    expect(container.textContent).toContain('settings.identityPromptSaved')
    expect(button('settings.brandModelsReset')).toBeDefined()
  })

  it('saves a persona prompt with its model', async () => {
    apiFetch.mockResolvedValueOnce(DEFAULTS)
    act(() => root.render(<BrandModelsSetting open />))
    await flush()
    const persona = container.querySelectorAll('textarea')[0] as HTMLTextAreaElement
    type(persona, 'Explicas como un profesor.')

    apiFetch.mockResolvedValueOnce({ custom: true, models: DEFAULTS.models })
    act(() => button('settings.identityPromptSave')!.click())
    await flush()
    const body = JSON.parse(String((apiFetch.mock.calls.at(-1)![1] as { body: string }).body))
    expect(body.models[0]).toMatchObject({ id: DEFAULTS.models[0].id, systemPrompt: 'Explicas como un profesor.' })
    expect(body.models[1].systemPrompt).toBeUndefined()
  })

  it('blocks saving an invalid row', async () => {
    apiFetch.mockResolvedValueOnce(DEFAULTS)
    act(() => root.render(<BrandModelsSetting open />))
    await flush()
    type(inputs()[0], 'auto')
    expect(container.textContent).toContain('settings.brandModelsInvalid')
    expect(button('settings.identityPromptSave')!.disabled).toBe(true)
  })
})
