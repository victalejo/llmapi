// Turns the files a user picks (or a whole folder, e.g. a code repository)
// into text documents for a project. Runs in the browser: the server only
// ever receives plain text.

export const MAX_FILES = 200
export const MAX_FILE_CHARS = 500_000
/** Bytes read at most: text past ~2 MB is over MAX_FILE_CHARS anyway; PDFs carry images. */
const MAX_TEXT_BYTES = 2_000_000
const MAX_PDF_BYTES = 50_000_000

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'mdx', 'rst', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'env.example',
  'xml', 'html', 'htm', 'css', 'scss', 'svg', 'sql', 'log', 'tex',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'rb', 'php', 'java', 'kt', 'kts', 'swift', 'go', 'rs', 'c', 'h', 'cc',
  'cpp', 'hpp', 'cs', 'dart', 'lua', 'r', 'scala', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'vue', 'svelte', 'astro',
  'graphql', 'gql', 'proto', 'dockerfile', 'makefile', 'gradle', 'properties',
])

/** Folders never worth reading from a repository. */
const SKIPPED_DIRS = /(^|\/)(node_modules|\.git|dist|build|out|bin|obj|\.next|\.nuxt|\.svelte-kit|vendor|target|__pycache__|\.venv|venv|coverage|\.idea|\.vscode|\.terraform|\.gradle|Pods)\//
/** Lockfiles, minified bundles, and files that usually hold secrets. */
const SKIPPED_FILES = /(^|\/)([^/]*\.lock|package-lock\.json|pnpm-lock\.yaml|[^/]*\.min\.(js|css)|\.env(\.[^/]*)?|\.npmrc|\.pypirc|\.netrc|id_(rsa|ed25519|ecdsa)[^/]*|[^/]*\.(pem|key|p12|pfx)|credentials[^/]*|[^/]*service[-_]?account[^/]*\.json)$/i

export interface PickedFile {
  /** Path inside a picked folder, or the file name. */
  path: string
  size: number
  type: string
  text: () => Promise<string>
  /** Raw bytes, for PDFs. */
  bytes?: () => Promise<ArrayBuffer>
}

export type ReadResult =
  | { ok: true; name: string; content: string }
  | { ok: false; name: string; reason: string }

function extensionOf(path: string): string {
  const base = path.split('/').pop()!.toLowerCase()
  if (base === 'dockerfile' || base === 'makefile') return base
  if (base.endsWith('.env.example')) return 'env.example'
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot + 1)
}

export function isPdf(file: Pick<PickedFile, 'path' | 'type'>): boolean {
  return file.type === 'application/pdf' || extensionOf(file.path) === 'pdf'
}

/** Whether a file should be read at all (before reading it). */
export function wanted(file: Pick<PickedFile, 'path' | 'type'>): boolean {
  if (SKIPPED_DIRS.test(file.path)) return false
  // A template of settings, without values: worth reading, unlike .env itself.
  if (extensionOf(file.path) === 'env.example') return true
  if (SKIPPED_FILES.test(file.path)) return false
  if (isPdf(file)) return true
  return file.type.startsWith('text/') || TEXT_EXTENSIONS.has(extensionOf(file.path))
}

/** Whether the file is small enough to read at all (checked before reading it). */
export function readableSize(file: Pick<PickedFile, 'path' | 'type' | 'size'>): boolean {
  return file.size <= (isPdf(file) ? MAX_PDF_BYTES : MAX_TEXT_BYTES)
}

/** Text that is really binary shows NUL characters early on. */
export function looksBinary(text: string): boolean {
  return text.slice(0, 8000).includes('\u0000')
}

export async function readPicked(
  file: PickedFile,
  readPdf: (file: PickedFile) => Promise<string>,
): Promise<ReadResult> {
  const name = file.path
  if (!readableSize(file)) return { ok: false, name, reason: 'es demasiado grande' }
  try {
    const content = isPdf(file) ? await readPdf(file) : await file.text()
    if (!content.trim()) return { ok: false, name, reason: 'no tiene texto' }
    if (looksBinary(content)) return { ok: false, name, reason: 'no es un archivo de texto' }
    if (content.length > MAX_FILE_CHARS) return { ok: false, name, reason: 'es demasiado grande' }
    return { ok: true, name, content }
  } catch {
    return { ok: false, name, reason: 'no se pudo leer' }
  }
}

export function fromBrowserFile(file: File): PickedFile {
  return {
    path: file.webkitRelativePath || file.name,
    size: file.size,
    type: file.type,
    text: () => file.text(),
    bytes: () => file.arrayBuffer(),
  }
}
