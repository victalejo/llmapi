// Naming a /chat conversation from its first message. The model is asked for
// a short title, but free models often answer with their reasoning instead
// ("The user wants a short title..."), so the answer is only used when it
// looks like a title; otherwise the conversation keeps its fallback title
// (the first message, shortened).

export const TITLE_PROMPT = 'Escribe un título breve (máximo 6 palabras), en el idioma del mensaje, para una conversación que empieza con el mensaje de abajo. Responde solo con el título, sin comillas, sin explicaciones y sin punto final.';
export const TITLE_MAX_TOKENS = 60;

const MAX_TITLE_CHARS = 60;
const MAX_TITLE_WORDS = 8;
// Openings of leaked reasoning, never of a title the prompt asks for.
const REASONING_START = /^(the user|user wants|okay|ok,|let me|i need|i'll|i will|we need|here is|here's|sure)\b/i;
const REASONING_WORDS = /\b(title|conversation|user|thinking|reasoning|analysis|process|razonamiento|análisis)\b/i;

export function cleanGeneratedTitle(raw: string): string | null {
  const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const line = text.split('\n').map(l => l.trim()).find(l => l.length > 0) ?? '';
  const title = line
    .replace(/^#+\s*/, '')
    .replace(/^\*\*[^*]*:\*\*\s*/, '')
    .replace(/^(t[ií]tulo|title)\s*:\s*/i, '')
    .replace(/\*\*/g, '')
    .replace(/^["'«“`]+|["'»”`.]+$/g, '')
    .trim();
  if (!title || title.length > MAX_TITLE_CHARS) return null;
  // A heading ("Thinking Process:") announces more text: not a title.
  if (title.endsWith(':')) return null;
  if (title.split(/\s+/).length > MAX_TITLE_WORDS) return null;
  if (REASONING_START.test(title) || REASONING_WORDS.test(title)) return null;
  return title;
}
