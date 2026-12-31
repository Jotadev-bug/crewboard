import { execFile, type ExecFileException } from 'node:child_process';
import { dirname } from 'node:path';
import { AdapterError } from '@crewboard/adapter-core';

export interface CommandOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Rejects with `AdapterError` when the process does not start (effect `none`) or does not end by
 * itself (effect `unknown`: what it asked for may have happened).
 */
export type RunCommand = (
  executable: string,
  args: readonly string[],
  timeoutMs: number,
) => Promise<CommandOutput>;

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * HERDR_* names the pane and the server of whoever started the connector, and GIT_* another
 * repository. The rest may hold secrets of ours or change how the programs run.
 */
const REMOVED_VARIABLES =
  /^(HERDR_|GIT_|CREWBOARD_|ELECTRON_|(DATABASE_URL|NODE_OPTIONS|BASH_ENV|ENV)$)/i;

const cleanEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !REMOVED_VARIABLES.test(name)),
  ),
  // Git fails instead of waiting for a password.
  GIT_TERMINAL_PROMPT: '0',
});

function toAdapterError(error: Partial<ExecFileException>): AdapterError {
  if (error.code === 'ENOENT') return new AdapterError('not_installed', 'none');
  if (error.code === 'EACCES' || error.code === 'EPERM') {
    return new AdapterError('permission_denied', 'none');
  }
  // Too much output also kills the process, but then `code` is a string.
  return error.killed && typeof error.code !== 'string'
    ? new AdapterError('timeout', 'unknown')
    : new AdapterError('unexpected_response', 'unknown');
}

/**
 * Runs a program without a shell. The original error is dropped on purpose: it contains the command
 * line, the output and local paths.
 */
export const runCommand: RunCommand = (executable, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    try {
      const child = execFile(
        executable,
        args,
        {
          // Not the connector's directory, which may be a repository.
          cwd: dirname(executable),
          encoding: 'utf8',
          env: cleanEnvironment(),
          killSignal: 'SIGKILL',
          maxBuffer: MAX_OUTPUT_BYTES,
          shell: false,
          timeout: timeoutMs,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (!error) resolve({ exitCode: 0, stdout, stderr });
          else if (typeof error.code === 'number')
            resolve({ exitCode: error.code, stdout, stderr });
          else reject(toAdapterError(error));
        },
      );
      child.stdin?.end();
    } catch (error) {
      // Some failures to start are thrown instead of passed to the callback.
      reject(toAdapterError(error as Partial<ExecFileException>));
    }
  });
