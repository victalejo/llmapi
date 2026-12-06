import { describe, expect, it } from 'vitest'
import { parseSseBuffer } from './chat-api'
import { sendable, workerSource } from './python-runner'

describe('python in the chat stream', () => {
  it('parses the python event the server sends', () => {
    const { events } = parseSseBuffer('event: python\ndata: {"runId":"r1","code":"print(1)"}\n\nevent: python\ndata: {"runId":3}\n\n')
    expect(events).toEqual([{ type: 'python', runId: 'r1', code: 'print(1)' }])
  })

  it('builds a worker that loads Pyodide from the given base and fences the network', () => {
    const base = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/'
    const source = workerSource(base)
    expect(source).toContain(`const BASE = ${JSON.stringify(base)}`)
    expect(source).toContain("import(BASE + 'pyodide.mjs')")
    expect(source).toContain("'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker'")
    expect(source).toContain('new Request(input, init)')
    expect(source).toContain('Sin acceso a internet desde Python.')
    // The source is valid JavaScript (an async module body).
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
    expect(() => new AsyncFunction(source.replace("await import(BASE + 'pyodide.mjs')", '({})'))).not.toThrow()
  })

  it('trims a result to what the server accepts', () => {
    const big = 'data:image/png;base64,' + 'A'.repeat(500_000)
    const ok = 'data:image/png;base64,AAAA'
    const result = sendable({ output: 'x'.repeat(200_000), error: 'e'.repeat(30_000), images: [big, ok, 'data:text/html,<b>', ok, ok, ok] })
    expect(result.output).toHaveLength(100_000)
    expect(result.error).toHaveLength(20_000)
    expect(result.images).toEqual([ok, ok, ok])
  })
})
