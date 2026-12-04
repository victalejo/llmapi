// The one-line agent setup command the Agents pages show. The CLI is this
// gateway's own package, served by the gateway itself at /cli/victalejo.tgz
// (see scripts/pack-cli.mjs), so the command always matches this deployment.

export const CLI_PACKAGE_PATH = '/cli/victalejo.tgz'

export function cliPackageUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}${CLI_PACKAGE_PATH}`
}

export function agentSetupCommand(origin: string, command: string): string {
  const root = origin.replace(/\/+$/, '')
  return `npx -y ${cliPackageUrl(root)} ${command} --url ${root}`
}
