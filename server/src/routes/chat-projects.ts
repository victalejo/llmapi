import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  addDocument,
  countProjects,
  createProject,
  deleteDocument,
  deleteProject,
  getProject,
  listProjects,
  updateProject,
  MAX_DOCUMENT_CHARS,
  MAX_DOCUMENT_NAME_LENGTH,
  MAX_INSTRUCTIONS_LENGTH,
  MAX_PROJECT_NAME_LENGTH,
  MAX_PROJECTS_PER_KEY,
  ProjectLimitError,
  type Project,
} from '../services/chat-projects.js';
import { isIndexing, scheduleIndexing } from '../services/chat-indexer.js';
import { badRequest, callerOf, conflict, idParam, notFound } from './chat-http.js';

// Projects of the /chat app, mounted under /chat/api/projects after the
// chat auth middleware:
//   GET    /                       — the caller's projects
//   POST   /                       — { name, instructions? }
//   GET    /:id                    — one project with its documents
//   PATCH  /:id                    — { name?, instructions? }
//   DELETE /:id                    — deletes it; its chats stay, detached
//   POST   /:id/documents          — { name, content }: text the browser read
//                                    from a file; embedded in the background
//   DELETE /:id/documents/:docId

export const chatProjectsRouter = Router();

const projectSchema = z.object({
  name: z.string().max(MAX_PROJECT_NAME_LENGTH).refine(s => s.trim().length > 0, 'name is empty'),
  instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH).optional(),
}).strict();

const patchSchema = projectSchema.partial().strict();

const documentSchema = z.object({
  name: z.string().max(MAX_DOCUMENT_NAME_LENGTH),
  // Room for whitespace the store trims; the store enforces the real cap.
  content: z.string().max(MAX_DOCUMENT_CHARS + 10_000),
}).strict();

const issues = (error: z.ZodError): string => error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join(', ');

/** The project with stalled documents (left mid-indexing by a restart) picked up again. */
function withIndexingResumed(project: Project): Project {
  for (const doc of project.documents) {
    if (doc.status === 'indexing' && !isIndexing(doc.id)) scheduleIndexing(doc.id);
  }
  return project;
}

function loadProject(req: Request, res: Response): Project | null {
  const id = idParam(req);
  const project = id === null ? null : getProject(callerOf(res).owner, id);
  if (!project) notFound(res, 'Project');
  return project;
}

chatProjectsRouter.get('/', (_req: Request, res: Response) => {
  res.json({ projects: listProjects(callerOf(res).owner) });
});

chatProjectsRouter.post('/', (req: Request, res: Response) => {
  const parsed = projectSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, issues(parsed.error));
  const { owner } = callerOf(res);
  if (countProjects(owner) >= MAX_PROJECTS_PER_KEY) {
    return conflict(res, `Límite de ${MAX_PROJECTS_PER_KEY} proyectos alcanzado: borra alguno para crear otro.`);
  }
  res.status(201).json(createProject(owner, parsed.data));
});

chatProjectsRouter.get('/:id', (req: Request, res: Response) => {
  const project = loadProject(req, res);
  if (project) res.json(withIndexingResumed(project));
});

chatProjectsRouter.patch('/:id', (req: Request, res: Response) => {
  const parsed = patchSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, issues(parsed.error));
  const project = loadProject(req, res);
  if (!project) return;
  res.json(updateProject(callerOf(res).owner, project.id, parsed.data));
});

chatProjectsRouter.delete('/:id', (req: Request, res: Response) => {
  const id = idParam(req);
  if (id === null || !deleteProject(callerOf(res).owner, id)) return notFound(res, 'Project');
  res.status(204).end();
});

chatProjectsRouter.post('/:id/documents', (req: Request, res: Response) => {
  const parsed = documentSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, issues(parsed.error));
  const project = loadProject(req, res);
  if (!project) return;
  try {
    const doc = addDocument(project.id, parsed.data.name, parsed.data.content);
    scheduleIndexing(doc.id);
    res.status(201).json(doc);
  } catch (err) {
    if (err instanceof ProjectLimitError) return badRequest(res, err.message);
    throw err;
  }
});

chatProjectsRouter.delete('/:id/documents/:docId', (req: Request, res: Response) => {
  const project = loadProject(req, res);
  if (!project) return;
  const docId = idParam(req, 'docId');
  if (docId === null || !deleteDocument(project.id, docId)) return notFound(res, 'Document');
  res.status(204).end();
});
