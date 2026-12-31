import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AdapterError } from '@crewboard/adapter-core';
import type { RunCommand } from './process.js';

const CHECKOUT_MS = 25_000;

/**
 * A new branch and folder, from the commit that the owner has checked out. It is the only time that
 * Git runs, and before there is an agent: what an agent writes in its folder could change what Git
 * executes. Hooks are off because some repositories keep them among their files.
 */
export async function createWorktree(
  run: RunCommand,
  git: string,
  { repository, folder, branch }: { repository: string; folder: string; branch: string },
): Promise<void> {
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 });
  const { exitCode } = await run(
    git,
    [
      ...['-C', repository, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'],
      ...['worktree', 'add', '--quiet', '--no-track', '-b', branch, folder, 'HEAD'],
    ],
    CHECKOUT_MS,
  );
  if (exitCode !== 0) throw new AdapterError('operation_failed', 'none');
}

/**
 * Leaves a text for the agent in a file of its own and returns its path inside the worktree. The
 * text must never go through the terminal: there, `!` runs a command and `@` reads any file.
 *
 * The folder is always new, so nothing that the agent left there is followed or overwritten, and it
 * ignores itself, so it is not committed by accident.
 */
export async function leaveMessage(worktree: string, text: string): Promise<string> {
  const name = `.crewboard-${randomBytes(8).toString('hex')}`;
  const folder = join(worktree, name);
  await mkdir(folder, { mode: 0o700 });
  await writeFile(join(folder, '.gitignore'), '*\n', { flag: 'wx' });
  await writeFile(join(folder, 'message.md'), text, { flag: 'wx', mode: 0o600 });
  return `${name}/message.md`;
}
