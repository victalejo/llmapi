// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ClientKeyLimitsEditor } from './client-key-limits-editor'

const apiFetch = vi.fn()
vi.mock('@/lib/api', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }))

let root: Root
let container: HTMLDivElement
beforeAll(() => { (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true })
beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container)
  root = createRoot(container)
  apiFetch.mockResolvedValue({ models: [{ id: 'vic', target: 'auto', description: '' }, { id: 'vic-pro', target: 'auto:smart', description: '' }] })
})
afterEach(() => { act(() => root.unmount()); container.remove(); apiFetch.mockReset() })

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const button = (label: string) =>
  [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined
const inputs = () => [...container.querySelectorAll('input')] as HTMLInputElement[]

function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function render(onSave = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => root.render(
    <QueryClientProvider client={client}>
      <ClientKeyLimitsEditor
        limits={{ dailyRequestCap: 10, dailyTokenCap: 0, monthlyRequestCap: 0, monthlyTokenCap: 0, expiresAt: null, allowedModels: [] }}
        usage={{ today: { requests: 3, tokens: 30 }, month: { requests: 3, tokens: 30 } }}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />
    </QueryClientProvider>,
  ))
  return onSave
}

describe('ClientKeyLimitsEditor', () => {
  it('saves edited caps and a model picked from the brand chips', async () => {
    const onSave = render()
    await flush()
    expect(inputs()[0].value).toBe('10')
    type(inputs()[3], '200000')
    act(() => button('vic-pro')!.click())
    act(() => button('common.save')!.click())
    expect(onSave).toHaveBeenCalledWith({
      dailyRequestCap: 10, dailyTokenCap: 0, monthlyRequestCap: 0, monthlyTokenCap: 200000, expiresAt: null, allowedModels: ['vic-pro'],
    })
  })

  it('refuses a non-numeric cap', async () => {
    const onSave = render()
    await flush()
    type(inputs()[1], 'mucho')
    act(() => button('common.save')!.click())
    expect(onSave).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('keys.limits.invalid')
  })
})
