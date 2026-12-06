import { CircleAlert, Code2 } from 'lucide-react'
import type { PythonRun } from './chat-api'
import { S } from './chat-strings'

// The Python an answer ran in this browser: the code, what it printed, and
// its figures. Collapsed by default; a run that failed says so in its title.

function Run({ run, n }: { run: PythonRun; n: number }) {
  return (
    <details className="group rounded-xl border bg-card text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-muted-foreground hover:text-foreground">
        {run.error ? <CircleAlert className="size-4 text-amber-600" /> : <Code2 className="size-4" />}
        <span>{run.error ? S.pythonFailed(n) : S.pythonRan(n)}</span>
        <span className="ms-auto text-xs group-open:hidden">{S.show}</span>
      </summary>
      <div className="space-y-2 border-t px-3 py-2">
        <pre className="max-h-80 overflow-auto rounded-lg bg-muted p-2 font-mono text-xs"><code>{run.code}</code></pre>
        {run.output.trim() && (
          <>
            <div className="text-xs font-medium text-muted-foreground">{S.pythonOutput}</div>
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-2 font-mono text-xs">{run.output}</pre>
          </>
        )}
        {run.error && (
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-amber-500/10 p-2 font-mono text-xs text-amber-800 dark:text-amber-300">{run.error}</pre>
        )}
      </div>
    </details>
  )
}

export function PythonRuns({ runs }: { runs?: PythonRun[] }) {
  if (!runs || runs.length === 0) return null
  const images = runs.flatMap(run => run.images)
  return (
    <div className="mt-3 space-y-2">
      {images.map((src, i) => (
        <img key={i} src={src} alt={S.pythonFigure(i + 1)} className="max-w-full rounded-xl border bg-white" loading="lazy" />
      ))}
      {runs.map((run, i) => <Run key={i} run={run} n={runs.length > 1 ? i + 1 : 0} />)}
    </div>
  )
}
