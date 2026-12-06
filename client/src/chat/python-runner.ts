// Runs Python in this browser with Pyodide, in a module Web Worker so a long
// computation never freezes the page. The worker starts from a blob: URL and
// so inherits the /chat page's CSP (server lib/chat-csp.ts): it can reach this
// origin and the Pyodide CDN only. Inside, fetch is narrowed further to the
// Pyodide files, and XMLHttpRequest / WebSocket are removed.
//
// A run that takes too long (or that the user stops) terminates the worker;
// the next run starts a fresh one.

export interface PythonResult {
  output: string
  error: string | null
  images: string[]
}

/** Time for one run once Python is loaded. */
export const RUN_TIMEOUT_MS = 30_000
/** Time for the first download of Pyodide (~10 MB) and its start. */
export const LOAD_TIMEOUT_MS = 90_000
const MAX_OUTPUT = 100_000

/** Python run before the user's code: plots render to PNG, not to a window. */
const PRELUDE = `
import os, warnings
os.environ.setdefault('MPLBACKEND', 'agg')
warnings.filterwarnings('ignore', message='.*non-interactive.*')
`

/** Python run after the user's code: the open matplotlib figures as PNG data URLs. */
const COLLECT_FIGURES = `
def __collect_figures():
    import sys
    if 'matplotlib.pyplot' not in sys.modules:
        return []
    import base64, io
    import matplotlib.pyplot as plt
    images = []
    for number in plt.get_fignums()[:3]:
        buffer = io.BytesIO()
        plt.figure(number).savefig(buffer, format='png', dpi=90, bbox_inches='tight')
        images.append('data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode())
    plt.close('all')
    return images
__collect_figures()
`

export function workerSource(base: string): string {
  return `
const BASE = ${JSON.stringify(base)};
const realFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  // Normalized the way fetch itself reads its arguments, then checked.
  let request;
  try { request = new Request(input, init); } catch (err) { return Promise.reject(err); }
  if (!request.url.startsWith(BASE)) return Promise.reject(new Error('Sin acceso a internet desde Python.'));
  return realFetch(new Request(request, { redirect: 'error' }));
};
for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker']) {
  try { Object.defineProperty(self, name, { value: undefined }); } catch {}
}
const { loadPyodide } = await import(BASE + 'pyodide.mjs');
const pyodide = await loadPyodide({ indexURL: BASE });
await pyodide.runPythonAsync(${JSON.stringify(PRELUDE)});
self.postMessage({ type: 'ready' });

self.onmessage = async ({ data }) => {
  let output = '';
  const write = line => { if (output.length < ${MAX_OUTPUT}) output += line + '\\n'; };
  pyodide.setStdout({ batched: write });
  pyodide.setStderr({ batched: write });
  let error = null;
  let images = [];
  try {
    await pyodide.loadPackagesFromImports(data.code, { messageCallback: () => {}, errorCallback: write });
    self.postMessage({ type: 'started', id: data.id });
    const globals = pyodide.globals.get('dict')();
    try {
      await pyodide.runPythonAsync(data.code, { globals });
    } catch (err) {
      error = String(err && err.message ? err.message : err);
    }
    try {
      const figures = await pyodide.runPythonAsync(${JSON.stringify(COLLECT_FIGURES)}, { globals });
      images = figures ? figures.toJs() : [];
      if (figures && figures.destroy) figures.destroy();
    } catch {}
    globals.destroy();
  } catch (err) {
    error = String(err && err.message ? err.message : err);
  }
  self.postMessage({ type: 'result', id: data.id, output: output.slice(0, ${MAX_OUTPUT}), error, images });
};
`
}

type WorkerMessage =
  | { type: 'ready' }
  /** Packages are loaded: the run itself starts now. */
  | { type: 'started'; id: number }
  | { type: 'result'; id: number; output: string; error: string | null; images: string[] }

/** What the server accepts per figure, and the share of the output worth sending. */
const MAX_IMAGE_LENGTH = 400_000
const MAX_ERROR = 20_000

interface Loaded {
  worker: Worker
  ready: Promise<void>
}

export class PythonRunner {
  private current: Loaded | null = null
  private nextId = 1

  private readonly base: string

  constructor(base: string) {
    this.base = base
  }

  /** The running worker, started (and Pyodide downloaded) on first use. */
  private load(): Loaded {
    if (this.current) return this.current
    const url = URL.createObjectURL(new Blob([workerSource(this.base)], { type: 'text/javascript' }))
    const worker = new Worker(url, { type: 'module' })
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Python tardó demasiado en cargar.')), LOAD_TIMEOUT_MS)
      worker.addEventListener('message', (event: MessageEvent<WorkerMessage>) => {
        if (event.data.type === 'ready') {
          clearTimeout(timer)
          resolve()
        }
      })
      worker.addEventListener('error', event => {
        clearTimeout(timer)
        reject(new Error(event.message || 'No se pudo cargar Python.'))
      })
    }).finally(() => URL.revokeObjectURL(url))
    const loaded = { worker, ready }
    // A failed load frees its own worker only: a newer one may have replaced it.
    ready.catch(() => this.kill(loaded))
    this.current = loaded
    return loaded
  }

  private kill(loaded: Loaded): void {
    loaded.worker.terminate()
    if (this.current === loaded) this.current = null
  }

  /** Kills the worker: a stuck run stops, and the next one starts fresh. */
  reset(): void {
    if (this.current) this.kill(this.current)
  }

  async run(code: string, signal?: AbortSignal): Promise<PythonResult> {
    try {
      return await this.runOnce(code, signal)
    } catch (err) {
      return { output: '', error: err instanceof Error ? err.message : 'No se pudo ejecutar Python.', images: [] }
    }
  }

  private async runOnce(code: string, signal?: AbortSignal): Promise<PythonResult> {
    const loaded = this.load()
    const stopped = new Promise<never>((_, reject) => {
      if (signal?.aborted) reject(new Error('Ejecución detenida.'))
      signal?.addEventListener('abort', () => reject(new Error('Ejecución detenida.')), { once: true })
    })
    await Promise.race([loaded.ready, stopped])
    const { worker } = loaded
    const id = this.nextId++
    return new Promise<PythonResult>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (result: PythonResult, kill: boolean) => {
        clearTimeout(timer)
        worker.removeEventListener('message', onMessage)
        signal?.removeEventListener('abort', onAbort)
        if (kill) this.kill(loaded)
        resolve(sendable(result))
      }
      const timeout = (ms: number, message: string) => {
        clearTimeout(timer)
        timer = setTimeout(() => finish({ output: '', error: message, images: [] }, true), ms)
      }
      const onMessage = (event: MessageEvent<WorkerMessage>) => {
        const data = event.data
        if (data.type === 'started' && data.id === id) {
          timeout(RUN_TIMEOUT_MS, `El código pasó de ${RUN_TIMEOUT_MS / 1000} s y se detuvo.`)
        } else if (data.type === 'result' && data.id === id) {
          finish({ output: data.output, error: data.error, images: data.images }, false)
        }
      }
      const onAbort = () => finish({ output: '', error: 'Ejecución detenida.', images: [] }, true)
      // Downloading packages (pandas, matplotlib…) has its own, longer budget.
      timeout(LOAD_TIMEOUT_MS, 'Los paquetes de Python tardaron demasiado en cargar.')
      worker.addEventListener('message', onMessage)
      if (signal?.aborted) return onAbort()
      signal?.addEventListener('abort', onAbort, { once: true })
      worker.postMessage({ id, code })
    })
  }
}

const isPng = (src: unknown): src is string => typeof src === 'string' && src.startsWith('data:image/png;base64,')

/** The result within what the server accepts, so a post never fails for size. */
export function sendable(result: PythonResult): PythonResult {
  return {
    output: result.output.slice(0, MAX_OUTPUT),
    error: result.error === null ? null : result.error.slice(0, MAX_ERROR),
    images: result.images.filter(src => isPng(src) && src.length <= MAX_IMAGE_LENGTH).slice(0, 3),
  }
}
