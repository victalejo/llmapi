// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IdentityPromptSetting } from './identity-prompt-setting'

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
const textarea = () => container.querySelector('textarea') as HTMLTextAreaElement
const button = (label: string) =>
  [...container.querySelectorAll('button')].find(b => b.textContent === label) as HTMLButtonElement | undefined

// React tracks the value through the native setter, so set it that way.
function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(textarea(), value)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('IdentityPromptSetting', () => {
  it('loads the stored prompt and saves an edit', async () => {
    apiFetch.mockResolvedValueOnce({ prompt: 'Eres Victalejo v1.' })
    act(() => root.render(<IdentityPromptSetting open />))
    await flush()
    expect(textarea().value).toBe('Eres Victalejo v1.')
    expect(button('settings.identityPromptSave')!.disabled).toBe(true)

    apiFetch.mockResolvedValueOnce({ prompt: 'Eres Victalejo v2.' })
    type('Eres Victalejo v2.')
    expect(button('settings.identityPromptSave')!.disabled).toBe(false)
    act(() => button('settings.identityPromptSave')!.click())
    await flush()
    expect(apiFetch).toHaveBeenLastCalledWith('/api/settings/identity-prompt', {
      method: 'PUT',
      body: JSON.stringify({ prompt: 'Eres Victalejo v2.' }),
    })
    expect(container.textContent).toContain('settings.identityPromptSaved')
  })

  it('turns it off by saving an empty prompt', async () => {
    apiFetch.mockResolvedValueOnce({ prompt: 'Eres Victalejo v1.' })
    act(() => root.render(<IdentityPromptSetting open />))
    await flush()
    apiFetch.mockResolvedValueOnce({ prompt: '' })
    act(() => button('settings.identityPromptClear')!.click())
    await flush()
    expect(apiFetch).toHaveBeenLastCalledWith('/api/settings/identity-prompt', {
      method: 'PUT',
      body: JSON.stringify({ prompt: '' }),
    })
    expect(textarea().value).toBe('')
    expect(button('settings.identityPromptClear')).toBeUndefined()
  })

  it('reports a failed save', async () => {
    apiFetch.mockResolvedValueOnce({ prompt: '' })
    act(() => root.render(<IdentityPromptSetting open />))
    await flush()
    apiFetch.mockRejectedValueOnce(new Error('offline'))
    type('Eres Victalejo v1.')
    act(() => button('settings.identityPromptSave')!.click())
    await flush()
    expect(container.textContent).toContain('settings.identityPromptError')
  })
})
