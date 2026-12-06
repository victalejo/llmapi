import { describe, expect, it } from 'vitest';
import { awaitPythonResult, deliverPythonResult, MAX_PYTHON_RUNS_PER_TURN, pythonOutputForModel } from '../../services/chat-python.js';
import { ToolSession, type PythonRunner } from '../../services/chat-tools.js';
import type { ChatToolCall } from '@freellmapi/shared/types.js';

const pythonCall = (code: string, id = 'c1'): ChatToolCall => ({
  id, type: 'function', function: { name: 'run_python', arguments: JSON.stringify({ code }) },
});
const noDeps = {
  search: async () => { throw new Error('no'); },
  read: async () => { throw new Error('no'); },
  remember: () => ({ ok: false as const, reason: 'empty' as const }),
  searchReady: () => false,
};

describe('python runs: waiting for the browser', () => {
  it('resolves with what the browser posts, once, for the right conversation only', async () => {
    const wait = awaitPythonResult(7, 'r1', new AbortController().signal);
    expect(deliverPythonResult(8, 'r1', { output: 'x', error: null, images: [] })).toBe(false);
    expect(deliverPythonResult(7, 'r1', { output: '4\n', error: null, images: [] })).toBe(true);
    expect(deliverPythonResult(7, 'r1', { output: 'again', error: null, images: [] })).toBe(false);
    expect(await wait).toEqual({ output: '4\n', error: null, images: [] });
  });

  it('gives up after the wait or when the user leaves', async () => {
    expect((await awaitPythonResult(1, 'slow', new AbortController().signal, 20)).error).toMatch(/no devolvió/);
    const controller = new AbortController();
    const wait = awaitPythonResult(1, 'gone', controller.signal);
    controller.abort();
    expect((await wait).error).toBe('Ejecución cancelada.');
    expect(deliverPythonResult(1, 'gone', { output: '', error: null, images: [] })).toBe(false);
  });

  it('formats output for the model, clipped, with errors and figures', () => {
    expect(pythonOutputForModel({ output: '', error: null, images: [] })).toBe('(sin salida impresa)');
    const text = pythonOutputForModel({ output: 'x'.repeat(9000), error: 'ZeroDivisionError', images: ['data:image/png;base64,AA'] });
    expect(text).toContain('…(recortado)');
    expect(text).toContain('Error:\nZeroDivisionError');
    expect(text).toContain('[1 figura(s) mostrada(s) al usuario]');
  });
});

describe('python runs: in a tool session', () => {
  it('runs code through the browser runner and keeps it in the meta', async () => {
    const runner: PythonRunner = async (_id, code) => ({
      output: code.includes('2+2') ? '4\n' : '',
      error: null,
      images: ['data:image/png;base64,AAAA', 'javascript:alert(1)'],
    });
    const session = new ToolSession(1, [], noDeps, false, runner);
    const run = await session.run(pythonCall('print(2+2)'), new AbortController().signal);
    expect(run).toMatchObject({ ok: true, label: 'Ejecutando Python' });
    expect(run.output).toContain('4');
    expect(session.meta()?.python).toEqual([{ code: 'print(2+2)', output: '4\n', error: null, images: ['data:image/png;base64,AAAA'] }]);
  });

  it('refuses without a browser runner, empty code and past the per-turn limit', async () => {
    const signal = new AbortController().signal;
    expect((await new ToolSession(1, [], noDeps).run(pythonCall('print(1)'), signal)).output).toMatch(/no está disponible/);
    const session = new ToolSession(1, [], noDeps, false, async () => ({ output: '', error: 'NameError', images: [] }));
    expect((await session.run(pythonCall('  '), signal)).ok).toBe(false);
    for (let i = 0; i < MAX_PYTHON_RUNS_PER_TURN; i++) expect((await session.run(pythonCall('x'), signal)).ok).toBe(false);
    expect((await session.run(pythonCall('x'), signal)).output).toMatch(/suficiente código/);
  });
});
