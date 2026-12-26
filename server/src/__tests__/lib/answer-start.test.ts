import { describe, expect, it } from 'vitest';
import type { ChatCompletionChunk, ChatCompletionResponse, ChatMessage } from '@freellmapi/shared/types.js';
import { LeadingBlankLineFilter, stripLeadingBlankLines, withCleanAnswerStart } from '../../lib/answer-start.js';
import type { BaseProvider } from '../../providers/base.js';

describe('stripLeadingBlankLines', () => {
  it('drops blank lines at the start only', () => {
    expect(stripLeadingBlankLines('\n\nLa Revolución\n\nFrancesa')).toBe('La Revolución\n\nFrancesa');
    expect(stripLeadingBlankLines(' \t\r\n\n391')).toBe('391');
  });

  it('keeps the indentation of the first line with text', () => {
    expect(stripLeadingBlankLines('\n    x = 1\n')).toBe('    x = 1\n');
    expect(stripLeadingBlankLines('  - item')).toBe('  - item');
  });
});

describe('LeadingBlankLineFilter', () => {
  const run = (parts: string[]) => {
    const filter = new LeadingBlankLineFilter();
    return parts.map(part => filter.push(part));
  };

  it('drops blank lines spread over several chunks', () => {
    expect(run(['\n', '\n', 'La', ' Revolución'])).toEqual(['', '', 'La', ' Revolución']);
    expect(run(['\n\nHola', '\n\nadiós'])).toEqual(['Hola', '\n\nadiós']);
  });

  it('holds spaces until it knows whether they are a blank line or an indent', () => {
    expect(run(['  ', '\n', '  ', 'x'])).toEqual(['', '', '', '  x']);
  });

  it('passes everything through once the answer has started', () => {
    expect(run(['Hola', '\n\n', '\n'])).toEqual(['Hola', '\n\n', '\n']);
  });
});

function fakeProvider(content: string, chunks: string[]) {
  const calls: ChatMessage[][] = [];
  const provider = {
    platform: 'groq',
    name: 'Fake',
    marker: 'kept',
    async chatCompletion(_k: string, messages: ChatMessage[]) {
      calls.push(messages);
      return { choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] } as unknown as ChatCompletionResponse;
    },
    async *streamChatCompletion(_k: string, messages: ChatMessage[]) {
      calls.push(messages);
      for (const text of chunks) {
        yield { choices: [{ index: 0, delta: { content: text }, finish_reason: null }] } as unknown as ChatCompletionChunk;
      }
    },
  };
  return { provider: provider as unknown as BaseProvider & { marker: string }, calls };
}

async function streamed(stream: AsyncGenerator<ChatCompletionChunk>): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += chunk.choices[0]?.delta?.content ?? '';
  return text;
}

describe('withCleanAnswerStart', () => {
  const ask: ChatMessage[] = [{ role: 'user', content: '¿17*23?' }];

  it('cleans the answer of both chat methods', async () => {
    const { provider } = fakeProvider('\n\n391', ['\n', '\n391']);
    const wrapped = withCleanAnswerStart(provider);
    const response = await wrapped.chatCompletion('k', ask, 'm');
    expect(response.choices[0].message.content).toBe('391');
    expect(await streamed(wrapped.streamChatCompletion('k', ask, 'm'))).toBe('391');
  });

  it('leaves a continued assistant prefill alone', async () => {
    const { provider } = fakeProvider('\n    return 1', ['\n', '    return 1']);
    const wrapped = withCleanAnswerStart(provider);
    const prefill: ChatMessage[] = [...ask, { role: 'assistant', content: 'def f():' }];
    expect((await wrapped.chatCompletion('k', prefill, 'm')).choices[0].message.content).toBe('\n    return 1');
    expect(await streamed(wrapped.streamChatCompletion('k', prefill, 'm'))).toBe('\n    return 1');
  });

  it('keeps the provider itself for everything else', async () => {
    const { provider, calls } = fakeProvider('ok', []);
    const wrapped = withCleanAnswerStart(provider);
    expect(wrapped.platform).toBe('groq');
    expect(wrapped.marker).toBe('kept');
    await wrapped.chatCompletion('k', ask, 'm');
    expect(calls).toEqual([ask]);
  });
});
