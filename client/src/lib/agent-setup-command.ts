// The one-line agent setup command the Agents pages show. The CLI is this
// gateway's own package, served by the gateway itself at /cli/victalejo.tgz
// (see scripts/pack-cli.mjs), so the command always matches this deployment.

export const CLI_PACKAGE_PATH = '/cli/victalejo.tgz'

export function cliPackageUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}${CLI_PACKAGE_PATH}`
}

// Claude Code alone carries ~40k tokens of system prompt, tools and rules, so
// compacting at auto's advertised ~105k window leaves too little room and a
// session compacts every few turns. The CLI now defaults to 200k; the flag is
// spelled out too so a copy of the CLI that npx cached earlier gets it as well.
export const CLAUDE_CONTEXT_WINDOW_FLAG = '--context-window 200k'

export function agentSetupCommand(origin: string, command: string): string {
  const root = origin.replace(/\/+$/, '')
  const extra = command === 'setup-claude' ? ` ${CLAUDE_CONTEXT_WINDOW_FLAG}` : ''
  return `npx -y ${cliPackageUrl(root)} ${command} --url ${root}${extra}`
}
