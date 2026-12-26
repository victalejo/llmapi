import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, Menu, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { I18nProvider } from '@/i18n'
import { ThemeProvider } from '@/theme'
import { cn } from '@/lib/utils'
import { getBrand } from '@/lib/brand'
import { ChatApiError, chatApi, fetchBrand, readStoredKey, storeKey, type ChatMe } from './chat-api'
import { ChatComposer } from './ChatComposer'
import { ChatLogin } from './ChatLogin'
import { ChatMemory } from './ChatMemory'
import { ChatSidebar } from './ChatSidebar'
import { ChatTasks } from './ChatTasks'
import { ChatThread } from './ChatThread'
import { ProjectHome } from './ProjectHome'
import { useProjects } from './use-projects'
import { S } from './chat-strings'
import { useChat } from './use-chat'

// The end-user chat at /chat: a ChatGPT-style app for the gateway's users,
// signed in with their own API key. Lives outside the dashboard shell (no
// admin session, no navbar).

interface Session {
  key: string
  me: ChatMe
}

function ChatScreen({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const [state, actions] = useChat(session.key, session.me, onLogout)
  const [projects, projectActions] = useProjects(session.key, onLogout)
  const [menuOpen, setMenuOpen] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [tasksOpen, setTasksOpen] = useState(false)
  const busy = state.streaming !== null
  const { reload } = actions
  const reloadQuietly = useCallback(() => void reload(true), [reload])

  // Scheduled tasks add chats while the page is open: refresh the list now
  // and then, and when the tab comes back.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void reload(true) }
    const timer = setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [reload])
  const activeProjectId = state.active ? state.active.projectId : state.projectId
  const activeProject = projects.projects.find(p => p.id === activeProjectId) ?? null
  const showProjectHome = !state.active && projects.open !== null && projects.open.id === state.projectId
  const title = state.active?.title || activeProject?.name || session.me.brand

  useEffect(() => { document.title = title }, [title])

  const openProject = (id: number) => {
    actions.newChat(id)
    void projectActions.openProject(id)
    setMenuOpen(false)
  }

  const createProject = async (name: string) => {
    const project = await projectActions.create(name)
    if (project) openProject(project.id)
  }

  const deleteProject = async (id: number) => {
    if (!(await projectActions.remove(id))) return
    actions.newChat(null)
    await actions.reload()
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground">
      <div
        className={cn(
          'fixed inset-y-0 start-0 z-30 transition-transform md:static md:translate-x-0',
          menuOpen ? 'translate-x-0' : '-translate-x-full rtl:translate-x-full',
        )}
      >
        <ChatSidebar
          brand={session.me.brand}
          userName={session.me.name}
          conversations={state.conversations}
          activeId={state.active?.id ?? null}
          busy={busy}
          onSelect={id => { void actions.select(id); setMenuOpen(false) }}
          onNew={() => { actions.newChat(null); void projectActions.openProject(null); setMenuOpen(false) }}
          onRename={(id, t) => void actions.rename(id, t)}
          onDelete={id => void actions.remove(id)}
          onLogout={onLogout}
          onMemory={() => { setMemoryOpen(true); setMenuOpen(false) }}
          onTasks={() => { setTasksOpen(true); setMenuOpen(false) }}
          projects={projects.projects}
          activeProjectId={activeProjectId}
          onOpenProject={openProject}
          onCreateProject={name => void createProject(name)}
        />
      </div>
      {menuOpen && (
        <button type="button" aria-label={S.closeMenu} className="fixed inset-0 z-20 bg-black/30 md:hidden" onClick={() => setMenuOpen(false)} />
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b px-3 py-2 md:hidden">
          <Button size="icon" variant="ghost" aria-label={menuOpen ? S.closeMenu : S.openMenu} onClick={() => setMenuOpen(o => !o)}>
            {menuOpen ? <X /> : <Menu />}
          </Button>
          <span className="truncate text-sm font-medium">{title}</span>
        </header>
        {state.active && activeProject && (
          <div className="mx-auto w-full max-w-3xl px-4 pt-3">
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => openProject(activeProject.id)}>
              <ChevronLeft /> {activeProject.name}
            </Button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {showProjectHome && projects.open ? (
            <ProjectHome
              project={projects.open}
              conversations={state.conversations}
              upload={projects.upload}
              notice={projects.notice}
              onSaveInstructions={instructions => void projectActions.update({ instructions })}
              onUpload={files => void projectActions.upload(files)}
              onRemoveDocument={id => void projectActions.removeDocument(id)}
              onOpenConversation={id => void actions.select(id)}
              onDeleteProject={() => void deleteProject(projects.open!.id)}
              onDismissNotice={projectActions.dismissNotice}
            />
          ) : (
            <ChatThread
              userName={session.me.name}
              models={session.me.models}
              messages={state.active?.messages ?? []}
              streaming={state.streaming}
              activity={state.activity}
              onRegenerate={() => void actions.regenerate()}
              onPickModel={actions.setModel}
            />
          )}
        </div>
        {(state.error || projects.error) && (
          <p role="alert" className="mx-auto w-full max-w-3xl px-4 pb-2 text-sm text-destructive">{state.error ?? projects.error}</p>
        )}
        <ChatComposer
          models={session.me.models}
          model={state.model}
          streaming={busy}
          onModelChange={actions.setModel}
          onSend={content => void actions.send(content)}
          onStop={actions.stop}
        />
      </main>
      <ChatMemory apiKey={session.key} open={memoryOpen} onClose={() => setMemoryOpen(false)} onUnauthorized={onLogout} />
      <ChatTasks
        apiKey={session.key}
        models={session.me.models}
        open={tasksOpen}
        onClose={() => setTasksOpen(false)}
        onUnauthorized={onLogout}
        onRunFinished={reloadQuietly}
        onOpenConversation={id => { reloadQuietly(); void actions.select(id) }}
      />
    </div>
  )
}

function ChatRoot() {
  const [session, setSession] = useState<Session | null>(null)
  const [checking, setChecking] = useState(() => readStoredKey() !== '')
  const [brand, setBrandName] = useState(getBrand)

  useEffect(() => {
    void fetchBrand().then(name => {
      if (!name) return
      setBrandName(name)
      document.title = name
    })
  }, [])

  useEffect(() => {
    const key = readStoredKey()
    if (!key) return
    chatApi.me(key)
      .then(me => setSession({ key, me }))
      .catch(err => { if (err instanceof ChatApiError && err.status === 401) storeKey('') })
      .finally(() => setChecking(false))
  }, [])

  const logout = useCallback(() => {
    storeKey('')
    setSession(null)
  }, [])

  if (checking) return <div className="min-h-dvh bg-background" aria-busy="true" />
  if (!session) {
    return <ChatLogin brand={brand} onLogin={(key, me) => { storeKey(key); setSession({ key, me }) }} />
  }
  return <ChatScreen session={session} onLogout={logout} />
}

export default function ChatApp() {
  return (
    <ThemeProvider>
      <I18nProvider initialLocale="es">
        <ChatRoot />
      </I18nProvider>
    </ThemeProvider>
  )
}
