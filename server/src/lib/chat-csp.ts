import type { NextFunction, Request, Response } from 'express';

// The /chat page runs Python with Pyodide in a Web Worker. That needs, on that
// page only: WebAssembly compilation, the Pyodide files from its CDN (scripts
// and fetches, scoped to the /pyodide/ path), and a worker started from a blob:
// URL (a blob worker inherits this page's policy, so the code it runs is held
// to the same connect-src: this origin and the Pyodide CDN, nothing else).

export const PYODIDE_VERSION = '314.0.8';
export const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const PYODIDE_SOURCE = 'https://cdn.jsdelivr.net/pyodide/';

const ADDITIONS: Record<string, string[]> = {
  'script-src': ["'wasm-unsafe-eval'", PYODIDE_SOURCE],
  'connect-src': [PYODIDE_SOURCE],
  'worker-src': ["'self'", 'blob:'],
};

/** The policy with what Pyodide needs added to its directives. */
export function withPythonSources(csp: string): string {
  const directives = csp.split(';').map(d => d.trim()).filter(Boolean);
  const seen = new Set<string>();
  const out = directives.map(directive => {
    const [name, ...values] = directive.split(/\s+/);
    const extra = ADDITIONS[name.toLowerCase()];
    if (!extra) return directive;
    seen.add(name.toLowerCase());
    return [name, ...values, ...extra.filter(v => !values.includes(v))].join(' ');
  });
  for (const [name, values] of Object.entries(ADDITIONS)) {
    if (!seen.has(name)) out.push(`${name} ${values.join(' ')}`);
  }
  return out.join('; ');
}

/** Whether a request is for the /chat page (not its API). */
export function isChatPage(path: string): boolean {
  return (path === '/chat' || path.startsWith('/chat/')) && !path.startsWith('/chat/api');
}

/** Middleware: relaxes the CSP set earlier (helmet) on the /chat page. */
export function chatPageCsp(req: Request, res: Response, next: NextFunction): void {
  if (isChatPage(req.path)) {
    const csp = res.getHeader('content-security-policy');
    if (typeof csp === 'string') res.setHeader('content-security-policy', withPythonSources(csp));
  }
  next();
}
