import type { PickedFile } from './read-files'

// Text of a PDF, extracted in the browser with pdf.js so the server never
// parses PDFs. pdf.js is loaded only when the first PDF is read.

const MAX_PAGES = 500

export async function readPdfText(file: PickedFile): Promise<string> {
  if (!file.bytes) throw new Error('no bytes')
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.bytes()) })
  try {
    const pdf = await task.promise
    const pages: string[] = []
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
      const page = await pdf.getPage(n)
      const content = await page.getTextContent()
      const text = content.items
        .map(item => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .trim()
      if (text) pages.push(`[Página ${n}]\n${text}`)
      page.cleanup()
    }
    if (pdf.numPages > MAX_PAGES) pages.push(`[Solo se leyeron las primeras ${MAX_PAGES} de ${pdf.numPages} páginas.]`)
    return pages.join('\n\n')
  } finally {
    await task.destroy()
  }
}
