import { useCallback, useEffect, useRef, useState } from 'react'
import { ChatApiError, chatApi, type Project, type ProjectSummary } from './chat-api'
import { MAX_FILES, readPicked, wanted, type PickedFile } from './read-files'
import { readPdfText } from './read-pdf'
import { S } from './chat-strings'

// Projects of the chat: the list, the open project (with its documents) and
// uploads. Polls the open project while a document is still being indexed.

const POLL_MS = 2500

export interface UploadProgress {
  done: number
  total: number
}

export interface ProjectsState {
  projects: ProjectSummary[]
  open: Project | null
  upload: UploadProgress | null
  /** Result of the last upload, e.g. files skipped and why. */
  notice: string | null
  error: string | null
}

export interface ProjectsActions {
  openProject: (id: number | null) => Promise<void>
  create: (name: string) => Promise<Project | null>
  update: (patch: { name?: string; instructions?: string }) => Promise<void>
  /** Deletes a project; false when the server refused. */
  remove: (id: number) => Promise<boolean>
  upload: (files: PickedFile[]) => Promise<void>
  removeDocument: (id: number) => Promise<void>
  dismissNotice: () => void
}

function summaryOf(project: Project): ProjectSummary {
  const { documents, ...summary } = project
  return { ...summary, documentCount: documents.length }
}

export function useProjects(apiKey: string, onUnauthorized: () => void): [ProjectsState, ProjectsActions] {
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [open, setOpen] = useState<Project | null>(null)
  const [upload, setUpload] = useState<UploadProgress | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The project the user last asked for: late answers about another are dropped.
  const wantedId = useRef<number | null>(null)

  const fail = useCallback((err: unknown) => {
    if (err instanceof ChatApiError && err.status === 401) onUnauthorized()
    else setError(err instanceof Error ? err.message : S.loadError)
  }, [onUnauthorized])

  useEffect(() => {
    let cancelled = false
    chatApi.projects(apiKey)
      .then(res => { if (!cancelled) setProjects(res.projects) })
      .catch(err => { if (!cancelled) fail(err) })
    return () => { cancelled = true }
  }, [apiKey, fail])

  const remember = useCallback((project: Project) => {
    if (wantedId.current === project.id) setOpen(project)
    setProjects(list => {
      const summary = summaryOf(project)
      return list.map(p => (p.id === project.id ? summary : p))
    })
  }, [])

  // Keep polling while a document is being indexed.
  const indexing = open?.documents.some(d => d.status === 'indexing') ?? false
  const openId = open?.id ?? null
  useEffect(() => {
    if (!indexing || openId === null) return
    const timer = setTimeout(() => {
      chatApi.project(apiKey, openId).then(remember).catch(fail)
    }, POLL_MS)
    return () => clearTimeout(timer)
  }, [apiKey, fail, indexing, openId, open?.documents, remember])

  const openProject = useCallback(async (id: number | null) => {
    setNotice(null)
    setError(null)
    wantedId.current = id
    if (id === null) {
      setOpen(null)
      return
    }
    try {
      const project = await chatApi.project(apiKey, id)
      if (wantedId.current === id) setOpen(project)
    } catch (err) {
      if (wantedId.current === id) fail(err)
    }
  }, [apiKey, fail])

  const create = useCallback(async (name: string) => {
    try {
      const project = await chatApi.createProject(apiKey, name)
      setProjects(list => [summaryOf(project), ...list])
      wantedId.current = project.id
      setOpen(project)
      return project
    } catch (err) {
      fail(err)
      return null
    }
  }, [apiKey, fail])

  const update = useCallback(async (patch: { name?: string; instructions?: string }) => {
    if (!open) return
    try {
      remember(await chatApi.updateProject(apiKey, open.id, patch))
    } catch (err) {
      fail(err)
    }
  }, [apiKey, fail, open, remember])

  const remove = useCallback(async (id: number) => {
    try {
      await chatApi.removeProject(apiKey, id)
      setProjects(list => list.filter(p => p.id !== id))
      if (wantedId.current === id) wantedId.current = null
      setOpen(current => (current?.id === id ? null : current))
      return true
    } catch (err) {
      fail(err)
      return false
    }
  }, [apiKey, fail])

  const uploadFiles = useCallback(async (files: PickedFile[]) => {
    if (!open || upload) return
    const projectId = open.id
    const picked = files.filter(wanted)
    const ignored = files.length - picked.length
    const batch = picked.slice(0, MAX_FILES)
    const problems: string[] = []
    setNotice(null)
    setError(null)
    setUpload({ done: 0, total: batch.length })
    for (const [i, file] of batch.entries()) {
      const read = await readPicked(file, readPdfText)
      if (!read.ok) {
        problems.push(`${read.name}: ${read.reason}`)
      } else {
        try {
          await chatApi.addDocument(apiKey, projectId, { name: read.name, content: read.content })
        } catch (err) {
          if (err instanceof ChatApiError && err.status === 401) return onUnauthorized()
          problems.push(`${read.name}: ${err instanceof Error ? err.message : S.loadError}`)
        }
      }
      setUpload({ done: i + 1, total: batch.length })
    }
    setUpload(null)
    const notes = [
      ...(ignored > 0 ? [S.filesIgnored(ignored)] : []),
      ...(picked.length > MAX_FILES ? [S.filesOverLimit(MAX_FILES)] : []),
      ...problems.slice(0, 8),
      ...(problems.length > 8 ? [S.moreProblems(problems.length - 8)] : []),
    ]
    setNotice(notes.length > 0 ? notes.join('\n') : null)
    try {
      remember(await chatApi.project(apiKey, projectId))
    } catch (err) {
      fail(err)
    }
  }, [apiKey, fail, onUnauthorized, open, remember, upload])

  const removeDocument = useCallback(async (id: number) => {
    if (!open) return
    try {
      await chatApi.removeDocument(apiKey, open.id, id)
      remember(await chatApi.project(apiKey, open.id))
    } catch (err) {
      fail(err)
    }
  }, [apiKey, fail, open, remember])

  const dismissNotice = useCallback(() => setNotice(null), [])

  return [
    { projects, open, upload, notice, error },
    { openProject, create, update, remove, upload: uploadFiles, removeDocument, dismissNotice },
  ]
}
