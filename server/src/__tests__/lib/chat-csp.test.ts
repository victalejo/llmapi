import { describe, expect, it } from 'vitest';
import { isChatPage, withPythonSources } from '../../lib/chat-csp.js';

describe('chat page CSP', () => {
  it('adds wasm, the Pyodide CDN and blob workers to the policy', () => {
    const csp = withPythonSources("default-src 'self';script-src 'self' 'sha256-x';connect-src 'self';img-src 'self' data:");
    expect(csp).toContain("script-src 'self' 'sha256-x' 'wasm-unsafe-eval' https://cdn.jsdelivr.net/pyodide/");
    expect(csp).toContain("connect-src 'self' https://cdn.jsdelivr.net/pyodide/");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain("img-src 'self' data:");
    expect(withPythonSources(csp)).toBe(csp);
  });

  it('applies to the /chat page, not its API or the dashboard', () => {
    expect(isChatPage('/chat')).toBe(true);
    expect(isChatPage('/chat/c/3')).toBe(true);
    expect(isChatPage('/chat/api/me')).toBe(false);
    expect(isChatPage('/chats')).toBe(false);
    expect(isChatPage('/')).toBe(false);
  });
});
