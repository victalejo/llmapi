import { useState } from 'react'
import { Brain, CalendarClock, FolderOpen, FolderPlus, LogOut, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { ConversationSummary, ProjectSummary } from './chat-api'
import { S } from './chat-strings'

interface ChatSidebarProps {
  brand: string
  userName: string
  conversations: ConversationSummary[]
  activeId: number | null
  busy: boolean
  onSelect: (id: number) => void
  onNew: () => void
  onRename: (id: number, title: string) => void
  onDelete: (id: number) => void
  onLogout: () => void
  onMemory: () => void
  onTasks: () => void
  projects: ProjectSummary[]
  activeProjectId: number | null
  onOpenProject: (id: number) => void
  onCreateProject: (name: string) => void
}

function NewProjectForm({ onCreate, onClose }: { onCreate: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState('')
  return (
    <form
      className="flex gap-1 px-2 py-1"
      onSubmit={e => {
        e.preventDefault()
        if (name.trim()) onCreate(name.trim())
        onClose()
      }}
    >
      <input
        autoFocus
        value={name}
        maxLength={200}
        placeholder={S.projectNamePlaceholder}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') onClose() }}
        className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-ring/50"
        aria-label={S.projectNamePlaceholder}
      />
      <Button size="sm" type="submit" disabled={!name.trim()}>{S.create}</Button>
    </form>
  )
}

function ProjectList(props: Pick<ChatSidebarProps, 'projects' | 'activeProjectId' | 'busy' | 'onOpenProject' | 'onCreateProject'>) {
  const [creating, setCreating] = useState(false)
  return (
    <div className="pb-2">
      <div className="flex items-center justify-between px-3 py-1">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{S.projects}</span>
        <Button size="icon-xs" variant="ghost" aria-label={S.newProject} onClick={() => setCreating(true)}>
          <FolderPlus />
        </Button>
      </div>
      {creating && <NewProjectForm onCreate={props.onCreateProject} onClose={() => setCreating(false)} />}
      {props.projects.map(p => (
        <button
          key={p.id}
          type="button"
          disabled={props.busy}
          onClick={() => props.onOpenProject(p.id)}
          className={cn(
            'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm',
            p.id === props.activeProjectId ? 'bg-accent' : 'hover:bg-muted/70',
          )}
          title={p.name}
        >
          <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{p.name}</span>
        </button>
      ))}
    </div>
  )
}

interface RowProps {
  conversation: ConversationSummary
  active: boolean
  busy: boolean
  onSelect: (id: number) => void
  onRename: (id: number, title: string) => void
  onDelete: (id: number) => void
}

function ConversationRow({ conversation, active, busy, onSelect, onRename, onDelete }: RowProps) {
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [title, setTitle] = useState(conversation.title)
  const label = conversation.title || S.untitled

  if (editing) {
    return (
      <form
        className="px-2 py-1"
        onSubmit={e => {
          e.preventDefault()
          setEditing(false)
          if (title.trim() && title.trim() !== conversation.title) onRename(conversation.id, title.trim())
        }}
      >
        <input
          autoFocus
          value={title}
          maxLength={200}
          onChange={e => setTitle(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={e => { if (e.key === 'Escape') setEditing(false) }}
          className="w-full rounded-md border bg-background px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-ring/50"
          aria-label={S.rename}
        />
      </form>
    )
  }

  return (
    <div className={cn('group flex items-center gap-1 rounded-lg pe-1', active ? 'bg-accent' : 'hover:bg-muted/70')}>
      <button
        type="button"
        disabled={busy}
        onClick={() => onSelect(conversation.id)}
        className="min-w-0 flex-1 truncate px-3 py-2 text-left text-sm"
        title={label}
      >
        {label}
      </button>
      {confirming ? (
        <span className="flex shrink-0 items-center gap-1 text-xs">
          <span className="text-muted-foreground">{S.confirmDelete}</span>
          <Button size="xs" variant="destructive" onClick={() => onDelete(conversation.id)}>{S.yes}</Button>
          <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>{S.no}</Button>
        </span>
      ) : (
        <span className="flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <Button size="icon-xs" variant="ghost" aria-label={S.rename} onClick={() => { setTitle(conversation.title); setEditing(true) }}>
            <Pencil />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={S.delete} onClick={() => setConfirming(true)}>
            <Trash2 />
          </Button>
        </span>
      )}
    </div>
  )
}

export function ChatSidebar(props: ChatSidebarProps) {
  return (
    <aside className="flex h-full w-72 flex-col border-e bg-muted/30">
      <div className="flex items-center justify-between gap-2 p-3">
        <span className="truncate font-semibold">{props.brand}</span>
        <Button size="sm" variant="outline" onClick={props.onNew} disabled={props.busy}>
          <MessageSquarePlus /> {S.newChat}
        </Button>
      </div>
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
        <ProjectList {...props} />
        <div className="px-3 py-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{S.chats}</div>
        {props.conversations.filter(c => c.projectId === null).map(c => (
          <ConversationRow
            key={c.id}
            conversation={c}
            active={c.id === props.activeId}
            busy={props.busy}
            onSelect={props.onSelect}
            onRename={props.onRename}
            onDelete={props.onDelete}
          />
        ))}
      </nav>
      <div className="space-y-1 border-t p-3 text-sm">
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={props.onMemory}>
            <Brain /> {S.memory}
          </Button>
          <Button size="sm" variant="ghost" onClick={props.onTasks}>
            <CalendarClock /> {S.tasks}
          </Button>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate ps-2.5 text-muted-foreground">{props.userName}</span>
          <Button size="sm" variant="ghost" onClick={props.onLogout}>
            <LogOut /> {S.logout}
          </Button>
        </div>
      </div>
    </aside>
  )
}
