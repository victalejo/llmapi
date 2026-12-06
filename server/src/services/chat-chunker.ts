// Splits a document into overlapping pieces for retrieval. Paragraphs stay
// whole when they fit; longer ones are cut at sentence or line ends, and a
// word-boundary cut is the last resort.

export const CHUNK_CHARS = 1200;
export const CHUNK_OVERLAP = 200;

/** Cut point at or before `max`: the last paragraph, line or sentence end, else a space. */
function cutPoint(text: string, max: number): number {
  if (text.length <= max) return text.length;
  const window = text.slice(0, max);
  const minimum = Math.floor(max * 0.5);
  for (const mark of ['\n\n', '\n', '. ', '? ', '! ', '; ', ', ', ' ']) {
    const at = window.lastIndexOf(mark);
    if (at >= minimum) return at + mark.length;
  }
  return max;
}

/** Start of the overlap: a word boundary inside the last CHUNK_OVERLAP chars. */
function overlapStart(chunk: string, overlap: number): number {
  if (chunk.length <= overlap) return chunk.length;
  const from = chunk.length - overlap;
  const space = chunk.indexOf(' ', from);
  return space === -1 ? chunk.length : space + 1;
}

export function chunkText(raw: string, size = CHUNK_CHARS, overlap = CHUNK_OVERLAP): string[] {
  const text = raw.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return [];
  const chunks: string[] = [];
  let rest = text;
  for (;;) {
    const cut = cutPoint(rest, size);
    const piece = rest.slice(0, cut).trim();
    if (piece) chunks.push(piece);
    if (cut >= rest.length) break;
    // Carry a little context into the next piece, without looping forever.
    const carry = rest.slice(overlapStart(rest.slice(0, cut), overlap), cut);
    const next = carry + rest.slice(cut);
    rest = next.length < rest.length ? next : rest.slice(cut);
  }
  return chunks;
}
