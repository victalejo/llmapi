// Packs the CLI workspace into client/dist/cli/victalejo.tgz, where the
// dashboard's static server publishes it. Agent setup commands then install it
// straight from this gateway:
//   npx -y https://<gateway>/cli/victalejo.tgz setup-claude --url https://<gateway>
// Runs after the client build, which empties client/dist.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'client', 'dist', 'cli');
const target = path.join(outDir, 'victalejo.tgz');

mkdirSync(outDir, { recursive: true });
rmSync(target, { force: true });

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const output = execFileSync(npm, ['pack', '-w', 'cli', '--pack-destination', outDir, '--json'], {
  cwd: root,
  encoding: 'utf8',
  shell: process.platform === 'win32',
});
const [{ filename }] = JSON.parse(output);
renameSync(path.join(outDir, path.basename(filename)), target);

const leftovers = readdirSync(outDir).filter(name => name !== 'victalejo.tgz');
for (const name of leftovers) rmSync(path.join(outDir, name), { force: true });
console.log(`CLI packed: ${path.relative(root, target)}`);
