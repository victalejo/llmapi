import { describe, expect, it } from 'vitest'
import { parseSseBuffer } from './chat-api'

describe('parseSseBuffer', () => {
  it('returns complete events and keeps the unfinished tail', () => {
    const buffer = 'event: delta\ndata: {"text":"Ho"}\n\nevent: delta\ndata: {"text":"la"}\n\nevent: do'
    const { events, rest } = parseSseBuffer(buffer)
    expect(events).toEqual([{ type: 'delta', text: 'Ho' }, { type: 'delta', text: 'la' }])
    expect(rest).toBe('event: do')
  })

  it('reads done, error and title events', () => {
    const message = { id: 1, role: 'assistant', content: 'Hola', model: null, isError: false, createdAt: 1 }
    const buffer = `event: done\ndata: ${JSON.stringify({ message })}\n\n`
      + 'event: title\ndata: {"title":"Saludo"}\n\n'
      + 'event: error\ndata: {"message":"Sin cupo"}\n\n'
    expect(parseSseBuffer(buffer).events).toEqual([
      { type: 'done', message },
      { type: 'title', title: 'Saludo' },
      { type: 'error', message: 'Sin cupo' },
    ])
  })

  it('skips malformed and unknown events', () => {
    const buffer = 'event: delta\ndata: {not json}\n\nevent: ping\ndata: {}\n\n'
    expect(parseSseBuffer(buffer).events).toEqual([])
  })
})
