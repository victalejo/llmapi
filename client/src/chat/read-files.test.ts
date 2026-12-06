import { describe, expect, it } from 'vitest'
import { looksBinary, readPicked, wanted, type PickedFile } from './read-files'

const file = (path: string, content: string, type = ''): PickedFile => ({
  path, size: content.length, type, text: async () => content,
})

describe('wanted', () => {
  it('takes text, code and PDF, and skips dependencies, builds and secrets', () => {
    expect(wanted(file('repo/src/app.ts', ''))).toBe(true)
    expect(wanted(file('notas.md', ''))).toBe(true)
    expect(wanted(file('libro.pdf', ''))).toBe(true)
    expect(wanted(file('foto.png', '', 'image/png'))).toBe(false)
    expect(wanted(file('repo/node_modules/x/index.js', ''))).toBe(false)
    expect(wanted(file('repo/.git/config', ''))).toBe(false)
    expect(wanted(file('repo/package-lock.json', ''))).toBe(false)
    expect(wanted(file('repo/.env', ''))).toBe(false)
    expect(wanted(file('repo/Dockerfile', ''))).toBe(true)
    expect(wanted(file('repo/.env.local', ''))).toBe(false)
    expect(wanted(file('repo/.env.example', ''))).toBe(true)
    expect(wanted(file('repo/Cargo.lock', ''))).toBe(false)
    expect(wanted(file('repo/keys/server.pem', ''))).toBe(false)
    expect(wanted(file('repo/gcp-service-account.json', ''))).toBe(false)
    expect(wanted(file('repo/bin/Debug/app.cs', ''))).toBe(false)
  })
})

describe('readPicked', () => {
  const noPdf = async () => { throw new Error('no pdf') }

  it('reads text, and uses the PDF reader for PDFs', async () => {
    expect(await readPicked(file('a.md', '# Hola'), noPdf)).toEqual({ ok: true, name: 'a.md', content: '# Hola' })
    expect(await readPicked(file('b.pdf', ''), async () => 'texto del pdf')).toMatchObject({ ok: true, content: 'texto del pdf' })
  })

  it('refuses files too large to read without reading them', async () => {
    const huge: PickedFile = { path: 'log.txt', size: 3_000_000, type: '', text: async () => { throw new Error('read') } }
    expect(await readPicked(huge, noPdf)).toMatchObject({ ok: false, reason: 'es demasiado grande' })
  })

  it('refuses empty, binary and unreadable files with a reason', async () => {
    expect(await readPicked(file('a.txt', '   '), noPdf)).toMatchObject({ ok: false, reason: 'no tiene texto' })
    expect(looksBinary('abc\u0000def')).toBe(true)
    expect(await readPicked(file('a.txt', 'a\u0000b'), noPdf)).toMatchObject({ ok: false })
    expect(await readPicked(file('b.pdf', ''), noPdf)).toMatchObject({ ok: false, reason: 'no se pudo leer' })
  })
})
