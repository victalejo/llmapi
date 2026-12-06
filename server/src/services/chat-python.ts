import type { ChatToolDefinition } from '@freellmapi/shared/types.js';

// Python for the /chat assistant, run in the user's browser (Pyodide in a Web
// Worker), never on this server. When the model calls run_python, the turn
// sends the code to the browser as a `python` SSE event and waits here until
// the browser posts the result (POST /conversations/:id/python-result), the
// time runs out, or the user leaves.
//
// The page's CSP (lib/chat-csp.ts) only lets the worker reach this origin and
// the Pyodide CDN, so code cannot send conversation data anywhere else.

/**
 * How long a run may take, Pyodide's first download (~10 MB) and package
 * downloads (pandas, matplotlib) included; the browser also limits the run.
 */
export const PYTHON_WAIT_MS = 240_000;
/** Runs per answer: enough to fix a mistake and retry, not to loop. */
export const MAX_PYTHON_RUNS_PER_TURN = 4;
/** Output handed back to the model. */
const OUTPUT_FOR_MODEL = 8000;
/** Output kept with the message for display. */
export const MAX_STORED_OUTPUT = 20_000;
export const MAX_CODE_LENGTH = 20_000;
export const MAX_IMAGES = 3;
/** Figures kept per answer, across its runs: they are stored with the message. */
export const MAX_IMAGES_PER_TURN = 4;
/** Base64 PNG data URL of one figure. */
export const MAX_IMAGE_LENGTH = 400_000;

export interface PythonResult {
  /** stdout and stderr, interleaved as printed. */
  output: string;
  /** The exception, when the code raised (or timed out). */
  error: string | null;
  /** Figures as data:image/png;base64 URLs. */
  images: string[];
}

export interface PythonRun extends PythonResult {
  code: string;
}

export const RUN_PYTHON: ChatToolDefinition = {
  type: 'function',
  function: {
    name: 'run_python',
    description: [
      'Ejecuta código Python 3 en el navegador del usuario (Pyodide) y devuelve lo que imprime.',
      'Úsala para cálculos exactos, analizar datos, convertir formatos o graficar.',
      'Hay numpy, pandas, matplotlib, scipy y sympy (se cargan solos al importarlos). Sin internet ni archivos del usuario.',
      'Usa print() para ver resultados; plt.show() muestra la figura al usuario.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', description: 'El programa completo.' } },
      required: ['code'],
    },
  },
};

export const PYTHON_PROMPT = [
  'También tienes run_python: ejecuta Python en el navegador del usuario.',
  'Úsala para cálculos que deban ser exactos, datos o gráficas, no para cosas que sabes responder directo.',
  'Si falla, corrige el código y vuelve a intentarlo. Luego explica el resultado; no repitas todo el código si el usuario no lo pidió.',
  'El usuario ve las figuras y el código debajo de tu respuesta.',
].join(' ');

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n…(recortado)` : text);

/** What the model reads back from a run. */
export function pythonOutputForModel(result: PythonResult): string {
  const parts: string[] = [];
  parts.push(result.output.trim() ? clip(result.output, OUTPUT_FOR_MODEL) : '(sin salida impresa)');
  if (result.error) parts.push(`Error:\n${clip(result.error, 3000)}`);
  if (result.images.length > 0) parts.push(`[${result.images.length} figura(s) mostrada(s) al usuario]`);
  return parts.join('\n\n');
}

interface Pending {
  conversationId: number;
  resolve: (result: PythonResult) => void;
}

const pending = new Map<string, Pending>();

const key = (conversationId: number, callId: string): string => `${conversationId}:${callId}`;

/**
 * Waits for the browser's result of a run. Resolves with an error result when
 * the time runs out or the signal aborts (the user left or stopped).
 */
export function awaitPythonResult(
  conversationId: number,
  callId: string,
  signal: AbortSignal,
  waitMs = PYTHON_WAIT_MS,
): Promise<PythonResult> {
  return new Promise(resolve => {
    const id = key(conversationId, callId);
    const finish = (result: PythonResult) => {
      if (!pending.has(id)) return;
      pending.delete(id);
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => finish({ output: '', error: 'Ejecución cancelada.', images: [] });
    const timer = setTimeout(
      () => finish({ output: '', error: `El navegador no devolvió resultado en ${Math.round(waitMs / 1000)} s.`, images: [] }),
      waitMs,
    );
    pending.set(id, { conversationId, resolve: finish });
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Hands a browser's result to the waiting turn; false when none waits for it. */
export function deliverPythonResult(conversationId: number, callId: string, result: PythonResult): boolean {
  const entry = pending.get(key(conversationId, callId));
  if (!entry || entry.conversationId !== conversationId) return false;
  entry.resolve(result);
  return true;
}
