import { randomBytes } from 'node:crypto';
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AdapterError } from '@crewboard/adapter-core';
import { runCommand, type RunCommand } from './process.js';

const CHECKOUT_MS = 20_000;
const READ_MS = 3_000;

/**
 * Whether the folder is the root of a repository. A worktree always has the whole of it, so with a
 * subfolder the agent would get more than what the owner chose.
 */
export async function isRepositoryRoot(
  git: string,
  folder: string,
  run: RunCommand = runCommand,
): Promise<boolean> {
  try {
    const args = ['-C', folder, 'rev-parse', '--show-toplevel'];
    const { exitCode, stdout } = await run(git, args, READ_MS);
    const root = stdout.replace(/\r?\n$/, '');
    // The real paths: Git follows links, and Windows has several spellings of the same one.
    return exitCode === 0 && root !== '' && (await realpath(root)) === (await realpath(folder));
  } catch {
    return false;
  }
}

/**
 * Whether Git refuses the bare repositories that it finds inside another. An agent can write one
 * with a configuration that runs a command as soon as the owner uses Git in that folder.
 */
export async function refusesEmbeddedRepositories(
  git: string,
  run: RunCommand = runCommand,
): Promise<boolean> {
  try {
    const { stdout } = await run(git, ['config', '--get', 'safe.bareRepository'], READ_MS);
    return stdout.trim() === 'explicit';
  } catch {
    return false;
  }
}

/** What Windows runs without its extension, and what other systems run. */
const CLAUDE = /^claude(\.(com|exe|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|msc|cpl))?$/i;

/** Some shells look for programs in the current folder first, and the pane starts in this one. */
export const hasClaude = async (folder: string): Promise<boolean> =>
  (await readdir(folder, { withFileTypes: true })).some(
    (entry) => !entry.isDirectory() && CLAUDE.test(entry.name),
  );

/** Whether a program, as it was started from `folder`, is one of its files. A bare name is not. */
export function isInside(folder: string, program: string): boolean {
  if (!/[\\/]/.test(program)) return false;
  const path = relative(folder, resolve(folder, program));
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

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
