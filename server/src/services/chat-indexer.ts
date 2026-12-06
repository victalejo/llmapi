import { getDb } from '../db/index.js';
import { listEmbeddingModels, runEmbeddings } from './embeddings.js';
import { documentsToIndex, setDocumentStatus } from './chat-projects.js';

// Embeds the chunks of /chat project documents, in the background after an
// upload. A document whose embeddings fail stays searchable by keywords
// (status 'failed' tells the user so).

/** Multilingual families first: users write in Spanish. */
const PREFERRED_FAMILIES = ['bge-m3', 'embed-multilingual-v3.0', 'qwen3-embedding-0.6b', 'gemini-embedding-001'];
const BATCH = 32;
/** Documents embedded at once: a folder upload must not flood the providers. */
const CONCURRENCY = 2;

export interface IndexerDeps {
  embed: (family: string, inputs: string[]) => Promise<number[][]>;
  /** Families to try, best first. */
  families: () => string[];
}

/** Enabled embedding families, the preferred multilingual ones first. */
export function candidateFamilies(): string[] {
  const enabled = [...new Set(listEmbeddingModels().filter(m => m.enabled === 1).map(m => m.family))];
  const preferred = PREFERRED_FAMILIES.filter(f => enabled.includes(f));
  return [...preferred, ...enabled.filter(f => !preferred.includes(f))];
}

const defaultDeps: IndexerDeps = {
  embed: async (family, inputs) => (await runEmbeddings(family, inputs)).vectors,
  families: candidateFamilies,
};

/**
 * Embeds a batch with the first family that answers. A family whose keys are
 * all spent or broken is skipped rather than failing the document.
 */
async function embedWithFallback(
  families: string[],
  inputs: string[],
  deps: IndexerDeps,
): Promise<{ family: string; vectors: number[][] }> {
  let lastError: unknown = new Error('no embedding family is enabled');
  for (const family of families) {
    try {
      const vectors = await deps.embed(family, inputs);
      if (vectors.length !== inputs.length) throw new Error(`expected ${inputs.length} vectors, got ${vectors.length}`);
      return { family, vectors };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/** Unit-length Float32 bytes, so cosine similarity is a dot product. */
export function encodeVector(vector: number[]): Buffer {
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
  const floats = Float32Array.from(vector, v => v / norm);
  return Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength);
}

export function decodeVector(blob: Uint8Array): Float32Array {
  const copy = new Uint8Array(blob);
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
}

const running = new Set<number>();
const queue: Array<{ documentId: number; deps: IndexerDeps }> = [];
const queued = new Set<number>();
let active = 0;

/** Whether a document is being embedded or waiting its turn. */
export function isIndexing(documentId: number): boolean {
  return running.has(documentId) || queued.has(documentId);
}

export async function indexDocument(documentId: number, deps: IndexerDeps = defaultDeps): Promise<void> {
  if (running.has(documentId)) return;
  running.add(documentId);
  try {
    // Once a family works it is kept for the rest of the document.
    let families = deps.families();
    if (families.length === 0) {
      setDocumentStatus(documentId, 'failed');
      return;
    }
    const db = getDb();
    const update = db.prepare('UPDATE chat_chunks SET embedding = ?, embed_family = ? WHERE id = ?');
    for (;;) {
      const batch = db.prepare(
        'SELECT id, content FROM chat_chunks WHERE document_id = ? AND embedding IS NULL ORDER BY ord LIMIT ?',
      ).all(documentId, BATCH) as Array<{ id: number; content: string }>;
      if (batch.length === 0) break;
      const { family, vectors } = await embedWithFallback(families, batch.map(chunk => chunk.content), deps);
      families = [family];
      batch.forEach((chunk, i) => update.run(encodeVector(vectors[i]), family, chunk.id));
    }
    setDocumentStatus(documentId, 'ready');
  } catch (err) {
    console.error(`[chat] indexing document ${documentId} failed:`, err instanceof Error ? err.message : err);
    setDocumentStatus(documentId, 'failed');
  } finally {
    running.delete(documentId);
  }
}

function drain(): void {
  while (active < CONCURRENCY && queue.length > 0) {
    const next = queue.shift()!;
    queued.delete(next.documentId);
    active++;
    void indexDocument(next.documentId, next.deps).finally(() => {
      active--;
      drain();
    });
  }
}

/** Queues a document for embedding without waiting; errors end as status 'failed'. */
export function scheduleIndexing(documentId: number, deps: IndexerDeps = defaultDeps): void {
  if (isIndexing(documentId)) return;
  queued.add(documentId);
  queue.push({ documentId, deps });
  drain();
}

let resumed = false;

/** Picks up documents a restart left half-embedded. Runs once per process. */
export function resumeIndexing(): number {
  if (resumed) return 0;
  resumed = true;
  const ids = documentsToIndex();
  for (const id of ids) scheduleIndexing(id);
  if (ids.length > 0) console.log(`[chat] resuming indexing of ${ids.length} document(s)`);
  return ids.length;
}
