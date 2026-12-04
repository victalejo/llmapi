// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { PublicModelNameSetting } from './public-model-name-setting'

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
const input = () => container.querySelector('input') as HTMLInputElement
const button = (label: string) =>
  [...container.querySelectorAll('button')].find(b => b.textContent === label) as HTMLButtonElement | undefined

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('PublicModelNameSetting', () => {
  it('saves a trimmed name', async () => {
    apiFetch.mockResolvedValueOnce({ name: '' })
    act(() => root.render(<PublicModelNameSetting open />))
    await flush()
    expect(container.textContent).toContain('settings.publicModelNameOff')

    apiFetch.mockResolvedValueOnce({ name: 'victalejo-v1' })
    type('  victalejo-v1 ')
    act(() => button('settings.identityPromptSave')!.click())
    await flush()
    expect(apiFetch).toHaveBeenLastCalledWith('/api/settings/public-model-name', {
      method: 'PUT',
      body: JSON.stringify({ name: 'victalejo-v1' }),
    })
    expect(input().value).toBe('victalejo-v1')
  })

  it('blocks invalid names', async () => {
    apiFetch.mockResolvedValueOnce({ name: '' })
    act(() => root.render(<PublicModelNameSetting open />))
    await flush()
    type('<bad>')
    expect(button('settings.identityPromptSave')!.disabled).toBe(true)
    expect(container.textContent).toContain('settings.publicModelNameInvalid')
  })

  it('turns it off', async () => {
    apiFetch.mockResolvedValueOnce({ name: 'victalejo-v1' })
    act(() => root.render(<PublicModelNameSetting open />))
    await flush()
    apiFetch.mockResolvedValueOnce({ name: '' })
    act(() => button('settings.identityPromptClear')!.click())
    await flush()
    expect(apiFetch).toHaveBeenLastCalledWith('/api/settings/public-model-name', {
      method: 'PUT',
      body: JSON.stringify({ name: '' }),
    })
    expect(input().value).toBe('')
  })
})
