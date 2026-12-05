import { describe, expect, it } from 'vitest'
import { agentSetupCommand, cliPackageUrl } from './agent-setup-command'

describe('agentSetupCommand', () => {
  it('installs the CLI from the gateway itself', () => {
    expect(agentSetupCommand('https://llm.victalejo.dev', 'setup-claude'))
      .toBe('npx -y https://llm.victalejo.dev/cli/victalejo.tgz setup-claude --url https://llm.victalejo.dev --context-window 200k')
  })

  it('ignores a trailing slash on the origin', () => {
    expect(cliPackageUrl('http://localhost:3001/')).toBe('http://localhost:3001/cli/victalejo.tgz')
    expect(agentSetupCommand('http://localhost:3001/', 'setup-codex'))
      .toBe('npx -y http://localhost:3001/cli/victalejo.tgz setup-codex --url http://localhost:3001')
  })
})
