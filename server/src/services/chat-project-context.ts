import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getProject } from './chat-projects.js';
import { documentsPrompt, searchProject, type RetrievalDeps } from './chat-retrieval.js';

// What a chat inside a project adds to the model's context: the project's
// instructions, and the pieces of its documents relevant to the user's last
// message (with the documents named, for the answer's meta).

const SHORT_FOLLOW_UP = 60;

export interface ProjectContext {
  prompt: string;
  documents: Array<{ id: number; name: string }>;
}

const textOf = (message: ChatMessage): string => (typeof message.content === 'string' ? message.content : '');

/**
 * The retrieval query: the last user message, plus the one before when the
 * last is a short follow-up ("¿y el segundo capítulo?") that means little alone.
 */
export function retrievalQuery(history: ChatMessage[]): string {
  const users = history.filter(m => m.role === 'user').map(textOf).filter(Boolean);
  const last = users.at(-1) ?? '';
  const previous = users.at(-2);
  return last.length < SHORT_FOLLOW_UP && previous ? `${previous}\n${last}` : last;
}

export async function projectContext(
  owner: number,
  projectId: number | null,
  history: ChatMessage[],
  deps?: RetrievalDeps,
): Promise<ProjectContext | null> {
  if (projectId === null) return null;
  const project = getProject(owner, projectId);
  if (!project) return null;
  const parts = [`Esta conversación es parte del proyecto «${project.name}».`];
  if (project.instructions) parts.push(`Instrucciones del proyecto:\n${project.instructions}`);
  if (project.documentCount === 0) return { prompt: parts.join('\n\n'), documents: [] };

  const hits = await searchProject(project.id, retrievalQuery(history), undefined, deps);
  parts.push(documentsPrompt(project.name, hits));
  const documents = [...new Map(hits.map(hit => [hit.documentId, { id: hit.documentId, name: hit.documentName }])).values()];
  return { prompt: parts.join('\n\n'), documents };
}
