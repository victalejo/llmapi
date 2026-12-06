import { getDb } from '../db/index.js';
import { chunkText } from './chat-chunker.js';

// Projects of the /chat app: a name, instructions the assistant follows in
// every chat of the project, and documents it answers from. Owned by a key
// like conversations (owner_key_id: client_profiles.id, or 0 for the unified
// key). Every function that takes an owner scopes by it.

export const MAX_PROJECTS_PER_KEY = 50;
export const MAX_DOCUMENTS_PER_PROJECT = 200;
export const MAX_DOCUMENT_CHARS = 500_000;
export const MAX_PROJECT_CHARS = 3_000_000;
export const MAX_PROJECT_NAME_LENGTH = 200;
export const MAX_INSTRUCTIONS_LENGTH = 8000;
export const MAX_DOCUMENT_NAME_LENGTH = 300;

export type DocumentStatus = 'indexing' | 'ready' | 'failed';

export interface ProjectSummary {
  id: number;
  name: string;
  instructions: string;
  documentCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface DocumentSummary {
  id: number;
  name: string;
  chars: number;
  status: DocumentStatus;
  createdAt: number;
}

export interface Project extends ProjectSummary {
  documents: DocumentSummary[];
}

export class ProjectLimitError extends Error {}

interface ProjectRow {
  id: number;
  name: string;
  instructions: string;
  created_at_ms: number;
  updated_at_ms: number;
  document_count: number;
}

interface DocumentRow {
  id: number;
  name: string;
  chars: number;
  status: DocumentStatus;
  created_at_ms: number;
}

const PROJECT_COLUMNS = `
  p.id, p.name, p.instructions, p.created_at_ms, p.updated_at_ms,
  (SELECT COUNT(*) FROM chat_documents d WHERE d.project_id = p.id) AS document_count`;

const toSummary = (row: ProjectRow): ProjectSummary => ({
  id: row.id,
  name: row.name,
  instructions: row.instructions,
  documentCount: row.document_count,
  createdAt: row.created_at_ms,
  updatedAt: row.updated_at_ms,
});

const toDocument = (row: DocumentRow): DocumentSummary => ({
  id: row.id,
  name: row.name,
  chars: row.chars,
  status: row.status,
  createdAt: row.created_at_ms,
});

const cleanName = (name: string, max: number): string => name.replace(/\s+/g, ' ').trim().slice(0, max);

export function listProjects(owner: number): ProjectSummary[] {
  const rows = getDb().prepare(
    `SELECT ${PROJECT_COLUMNS} FROM chat_projects p WHERE p.owner_key_id = ? ORDER BY p.updated_at_ms DESC, p.id DESC`,
  ).all(owner) as ProjectRow[];
  return rows.map(toSummary);
}

export function documentsOf(projectId: number): DocumentSummary[] {
  const rows = getDb().prepare(
    'SELECT id, name, chars, status, created_at_ms FROM chat_documents WHERE project_id = ? ORDER BY id',
  ).all(projectId) as DocumentRow[];
  return rows.map(toDocument);
}

export function getProject(owner: number, id: number): Project | null {
  const row = getDb().prepare(
    `SELECT ${PROJECT_COLUMNS} FROM chat_projects p WHERE p.id = ? AND p.owner_key_id = ?`,
  ).get(id, owner) as ProjectRow | undefined;
  return row ? { ...toSummary(row), documents: documentsOf(row.id) } : null;
}

export function countProjects(owner: number): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM chat_projects WHERE owner_key_id = ?').get(owner) as { n: number }).n;
}

export function createProject(owner: number, input: { name: string; instructions?: string }, now = Date.now()): Project {
  const result = getDb().prepare(
    'INSERT INTO chat_projects (owner_key_id, name, instructions, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?)',
  ).run(
    owner,
    cleanName(input.name, MAX_PROJECT_NAME_LENGTH),
    (input.instructions ?? '').trim().slice(0, MAX_INSTRUCTIONS_LENGTH),
    now,
    now,
  );
  return getProject(owner, Number(result.lastInsertRowid))!;
}

export function updateProject(
  owner: number,
  id: number,
  patch: { name?: string; instructions?: string },
  now = Date.now(),
): Project | null {
  const current = getProject(owner, id);
  if (!current) return null;
  getDb().prepare('UPDATE chat_projects SET name = ?, instructions = ?, updated_at_ms = ? WHERE id = ?').run(
    patch.name !== undefined ? cleanName(patch.name, MAX_PROJECT_NAME_LENGTH) : current.name,
    patch.instructions !== undefined ? patch.instructions.trim().slice(0, MAX_INSTRUCTIONS_LENGTH) : current.instructions,
    now,
    id,
  );
  return getProject(owner, id);
}

/** Deletes a project with its documents; its conversations stay, detached. */
export function deleteProject(owner: number, id: number): boolean {
  const db = getDb();
  if (!getProject(owner, id)) return false;
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE chat_conversations SET project_id = NULL WHERE project_id = ? AND owner_key_id = ?').run(id, owner);
    db.prepare('DELETE FROM chat_chunks WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM chat_documents WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM chat_projects WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return true;
}

export function deleteProjectsOf(owner: number): number {
  const ids = (getDb().prepare('SELECT id FROM chat_projects WHERE owner_key_id = ?').all(owner) as Array<{ id: number }>);
  for (const { id } of ids) deleteProject(owner, id);
  return ids.length;
}

function projectChars(projectId: number): number {
  return (getDb().prepare('SELECT COALESCE(SUM(chars), 0) AS n FROM chat_documents WHERE project_id = ?').get(projectId) as { n: number }).n;
}

/**
 * Stores a document as chunks waiting to be embedded (status 'indexing').
 * Throws ProjectLimitError with a user-facing message past a limit.
 */
export function addDocument(projectId: number, name: string, content: string, now = Date.now()): DocumentSummary {
  const text = content.replaceAll('\u0000', '').trim();
  if (!text) throw new ProjectLimitError('El documento está vacío.');
  if (text.length > MAX_DOCUMENT_CHARS) {
    throw new ProjectLimitError(`El documento pasa de ${MAX_DOCUMENT_CHARS.toLocaleString('es')} caracteres.`);
  }
  const db = getDb();
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM chat_documents WHERE project_id = ?').get(projectId) as { n: number };
  if (n >= MAX_DOCUMENTS_PER_PROJECT) throw new ProjectLimitError(`El proyecto ya tiene ${MAX_DOCUMENTS_PER_PROJECT} documentos.`);
  if (projectChars(projectId) + text.length > MAX_PROJECT_CHARS) {
    throw new ProjectLimitError(`El proyecto pasaría de ${MAX_PROJECT_CHARS.toLocaleString('es')} caracteres en total.`);
  }
  const chunks = chunkText(text);
  db.exec('BEGIN');
  try {
    const doc = db.prepare(
      "INSERT INTO chat_documents (project_id, name, chars, status, created_at_ms) VALUES (?, ?, ?, 'indexing', ?)",
    ).run(projectId, cleanName(name, MAX_DOCUMENT_NAME_LENGTH) || 'documento', text.length, now);
    const documentId = Number(doc.lastInsertRowid);
    const insert = db.prepare('INSERT INTO chat_chunks (document_id, project_id, ord, content) VALUES (?, ?, ?, ?)');
    chunks.forEach((chunk, ord) => insert.run(documentId, projectId, ord, chunk));
    db.prepare('UPDATE chat_projects SET updated_at_ms = ? WHERE id = ?').run(now, projectId);
    db.exec('COMMIT');
    return toDocument(db.prepare(
      'SELECT id, name, chars, status, created_at_ms FROM chat_documents WHERE id = ?',
    ).get(documentId) as DocumentRow);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteDocument(projectId: number, documentId: number): boolean {
  const db = getDb();
  db.prepare('DELETE FROM chat_chunks WHERE document_id = ? AND project_id = ?').run(documentId, projectId);
  return db.prepare('DELETE FROM chat_documents WHERE id = ? AND project_id = ?').run(documentId, projectId).changes > 0;
}

export function setDocumentStatus(documentId: number, status: DocumentStatus): void {
  getDb().prepare('UPDATE chat_documents SET status = ? WHERE id = ?').run(status, documentId);
}

/** Documents still waiting for embeddings (e.g. after a restart). */
export function documentsToIndex(): number[] {
  return (getDb().prepare("SELECT id FROM chat_documents WHERE status = 'indexing' ORDER BY id").all() as Array<{ id: number }>)
    .map(row => row.id);
}
