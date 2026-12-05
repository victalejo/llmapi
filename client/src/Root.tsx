import { Suspense, lazy } from 'react'
import App from './App'

// /chat is the end-user chat, a separate app signed in with an API key rather
// than a dashboard session; it is code-split so the dashboard never loads it.
const ChatApp = lazy(() => import('./chat/ChatApp'))

export function Root() {
  if (!/^\/chat(\/|$)/.test(window.location.pathname)) return <App />
  return (
    <Suspense fallback={<div className="min-h-dvh bg-background" />}>
      <ChatApp />
    </Suspense>
  )
}
