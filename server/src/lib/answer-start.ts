import type { ChatCompletionChunk, ChatCompletionResponse, ChatMessage } from '@freellmapi/shared/types.js';
import type { BaseProvider } from '../providers/base.js';

// Some models open their answer with blank lines ("\n\nLa Revolución…"):
// typically reasoning models that put their thinking in a separate field and
// start the content with the newlines that followed it. Chat clients then show
// an empty gap above the answer. The router hands every route a provider
// wrapped by withCleanAnswerStart, so the OpenAI, Anthropic, Responses, Gemini
// and Ollama surfaces (and /chat, which goes through the OpenAI one) all get
// the answer without them.
//
// Only whole blank lines at the very start go: the first line with text keeps
// its indentation and the rest of the answer is untouched. A request whose last
// message is the assistant's (a prefill the model continues) is left as is:
// there a leading newline is part of the text.

const LEADING_BLANK_LINES = /^(?:[ \t]*\r?\n)+/;

export function stripLeadingBlankLines(text: string): string {
  return text.replace(LEADING_BLANK_LINES, '');
}

/** Streaming form. Holds the start of the answer only while it is blank, at
 *  most one partial line of spaces or tabs, then passes everything through. */
export class LeadingBlankLineFilter {
  private started = false;
  private held = '';

  push(text: string): string {
    if (this.started || text.length === 0) return text;
    const pending = stripLeadingBlankLines(this.held + text);
    if (/^[ \t]*$/.test(pending)) {
      // Spaces with no newline yet: a blank line or the first line's indent.
      this.held = pending;
      return '';
    }
    this.started = true;
    this.held = '';
    return pending;
  }
}

function continuesAssistant(messages: ChatMessage[]): boolean {
  return messages[messages.length - 1]?.role === 'assistant';
}

function cleanResponse(response: ChatCompletionResponse): ChatCompletionResponse {
  for (const choice of response?.choices ?? []) {
    const message = choice?.message as { content?: unknown } | undefined;
    if (message && typeof message.content === 'string') message.content = stripLeadingBlankLines(message.content);
  }
  return response;
}

async function* cleanStream(stream: AsyncGenerator<ChatCompletionChunk>): AsyncGenerator<ChatCompletionChunk> {
  const filters = new Map<number, LeadingBlankLineFilter>();
  for await (const chunk of stream) {
    for (const choice of chunk?.choices ?? []) {
      const delta = choice?.delta;
      if (!delta || typeof delta.content !== 'string') continue;
      const index = choice.index ?? 0;
      let filter = filters.get(index);
      if (!filter) filters.set(index, filter = new LeadingBlankLineFilter());
      delta.content = filter.push(delta.content);
    }
    yield chunk;
  }
}

/** The provider, seen through an object whose two chat methods drop the
 *  answer's leading blank lines. Everything else (platform, name, other
 *  methods) comes from the provider itself, looked up at call time. */
export function withCleanAnswerStart<P extends BaseProvider>(provider: P): P {
  const wrapped = Object.create(provider) as P;
  // The arguments go on exactly as given.
  wrapped.chatCompletion = async (...args: Parameters<BaseProvider['chatCompletion']>) => {
    const response = await provider.chatCompletion(...args);
    return continuesAssistant(args[1]) ? response : cleanResponse(response);
  };
  wrapped.streamChatCompletion = (...args: Parameters<BaseProvider['streamChatCompletion']>) => {
    const stream = provider.streamChatCompletion(...args);
    return continuesAssistant(args[1]) ? stream : cleanStream(stream);
  };
  return wrapped;
}
