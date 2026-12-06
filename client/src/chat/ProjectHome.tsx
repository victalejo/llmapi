import { useEffect, useRef, useState } from 'react'
import { FileText, FolderUp, Loader2, MessageSquare, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { ConversationSummary, DocumentStatus, Project } from './chat-api'
import { fromBrowserFile, type PickedFile } from './read-files'
import type { UploadProgress } from './use-projects'
import { S } from './chat-strings'

// The page of an open project when no chat of it is open: its instructions,
// its documents (with upload), and its chats. The composer below the page
// starts a new chat in the project.

interface ProjectHomeProps {
  project: Project
  conversations: ConversationSummary[]
  upload: UploadProgress | null
  notice: string | null
  onSaveInstructions: (instructions: string) => void
  onUpload: (files: PickedFile[]) => void
  onRemoveDocument: (id: number) => void
  onOpenConversation: (id: number) => void
  onDeleteProject: () => void
  onDismissNotice: () => void
}

const STATUS_LABEL: Record<DocumentStatus, string> = {
  indexing: S.statusIndexing,
  ready: S.statusReady,
  failed: S.statusFailed,
}

function Instructions({ value, onSave }: { value: string; onSave: (text: string) => void }) {
  const [draft, setDraft] = useState(value)
  const dirty = draft.trim() !== value.trim()
  return (
    <section className="space-y-2">
      <div>
        <h2 className="text-sm font-semibold">{S.instructions}</h2>
        <p className="text-xs text-muted-foreground">{S.instructionsHint}</p>
      </div>
      <Textarea
        value={draft}
        maxLength={8000}
        rows={4}
        placeholder={S.instructionsPlaceholder}
        onChange={e => setDraft(e.target.value)}
        aria-label={S.instructions}
      />
      <div className="flex justify-end">
        <Button size="sm" variant={dirty ? 'default' : 'ghost'} disabled={!dirty} onClick={() => onSave(draft)}>
          {dirty ? S.save : S.saved}
        </Button>
      </div>
    </section>
  )
}

function Documents({ project, upload, notice, onUpload, onRemoveDocument, onDismissNotice }: Pick<
  ProjectHomeProps, 'project' | 'upload' | 'notice' | 'onUpload' | 'onRemoveDocument' | 'onDismissNotice'
>) {
  const filesRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // Folder picking is non-standard: set the attribute React does not know.
    folderRef.current?.setAttribute('webkitdirectory', '')
  }, [])

  const picked = (input: HTMLInputElement | null) => {
    if (!input?.files) return
    onUpload([...input.files].map(fromBrowserFile))
    input.value = ''
  }

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{S.documents}</h2>
          <p className="text-xs text-muted-foreground">{S.documentsHint}</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={upload !== null} onClick={() => filesRef.current?.click()}>
            <Upload /> {S.uploadFiles}
          </Button>
          <Button size="sm" variant="outline" disabled={upload !== null} onClick={() => folderRef.current?.click()}>
            <FolderUp /> {S.uploadFolder}
          </Button>
        </div>
        <input ref={filesRef} type="file" multiple hidden onChange={e => picked(e.currentTarget)} />
        <input ref={folderRef} type="file" multiple hidden onChange={e => picked(e.currentTarget)} />
      </div>
      {upload && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
          <Loader2 className="size-4 animate-spin" /> {S.uploading(upload.done, upload.total)}
        </p>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
          <p className="min-w-0 flex-1 whitespace-pre-line">{notice}</p>
          <button type="button" className="text-muted-foreground hover:text-foreground" onClick={onDismissNotice}>✕</button>
        </div>
      )}
      {project.documents.length === 0 ? (
        <p className="text-sm text-muted-foreground">{S.noDocuments}</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {project.documents.map(doc => (
            <li key={doc.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate" title={doc.name}>{doc.name}</span>
              <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{S.chars(doc.chars)}</span>
              <span
                className={cn(
                  'shrink-0 rounded-full px-2 py-0.5 text-xs',
                  doc.status === 'ready' && 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
                  doc.status === 'indexing' && 'bg-muted text-muted-foreground',
                  doc.status === 'failed' && 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
                )}
              >
                {STATUS_LABEL[doc.status]}
              </span>
              <Button size="icon-xs" variant="ghost" aria-label={S.delete} onClick={() => onRemoveDocument(doc.id)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function ProjectHome(props: ProjectHomeProps) {
  const { project, conversations } = props
  const [confirmDelete, setConfirmDelete] = useState(false)
  const chats = conversations.filter(c => c.projectId === project.id)

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 truncate text-xl font-semibold">{project.name}</h1>
        {confirmDelete ? (
          <span className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">{S.deleteProjectConfirm}</span>
            <Button size="xs" variant="destructive" onClick={props.onDeleteProject}>{S.yes}</Button>
            <Button size="xs" variant="ghost" onClick={() => setConfirmDelete(false)}>{S.no}</Button>
          </span>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
            <Trash2 /> {S.deleteProject}
          </Button>
        )}
      </header>
      <Instructions key={project.id} value={project.instructions} onSave={props.onSaveInstructions} />
      <Documents {...props} />
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">{S.projectChats}</h2>
        {chats.length === 0 ? (
          <p className="text-sm text-muted-foreground">{S.noProjectChats}</p>
        ) : (
          <ul className="space-y-1">
            {chats.map(c => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => props.onOpenConversation(c.id)}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted/70"
                >
                  <MessageSquare className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{c.title || S.untitled}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
