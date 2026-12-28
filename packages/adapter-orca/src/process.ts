import { execFile, type ExecFileException } from 'node:child_process';
import { dirname } from 'node:path';
import { AdapterError } from '@crewboard/adapter-core';

export interface CommandLimits {
  timeoutMs: number;
  /** Applies to stdout and stderr separately. */
  maxOutputBytes: number;
}

export interface CommandOutput {
  exitCode: number;
  stdout: string;
}

/** Rejects with `AdapterError` when the process does not start or does not end by itself. */
export type RunCommand = (
  executable: string,
  args: readonly string[],
  limits: CommandLimits,
) => Promise<CommandOutput>;

/**
 * ORCA_* can point the CLI to somebody else's runtime (ADR-005). ELECTRON_* and NODE_OPTIONS change
 * how it runs. The rest may hold secrets of ours that Orca has no use for.
 */
const REMOVED_VARIABLES = /^(ORCA_|CREWBOARD_|ELECTRON_|(DATABASE_URL|NODE_OPTIONS)$)/i;

const cleanEnvironment = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !REMOVED_VARIABLES.test(name)));

function toAdapterError(error: Partial<ExecFileException>): AdapterError {
  if (error.code === 'ENOENT') return new AdapterError('not_installed', 'none');
  if (error.code === 'EACCES' || error.code === 'EPERM') {
    return new AdapterError('permission_denied', 'none');
  }
  // Too much output also kills the process, but then `code` is a string.
  if (error.killed && typeof error.code !== 'string') return new AdapterError('timeout', 'none');
  return new AdapterError('unexpected_response', 'none');
}

/**
 * Runs a command without a shell. The original error is dropped on purpose: it contains the command
 * line, stderr and local paths.
 *
 * Only for commands that change nothing: every failure is reported with effect `none` and a slow
 * process is killed without warning. An operation with effects needs another function.
 *
 * On Windows `orca.exe` is a launcher and killing it leaves its child running. Orca ends that child
 * by itself after 60 s without an answer. The tree is not killed because it is found by process id,
 * and Windows reuses them: it could stop something that belongs to the user.
 */
export const runCommand: RunCommand = (executable, args, { timeoutMs, maxOutputBytes }) =>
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
          maxBuffer: maxOutputBytes,
          shell: false,
          timeout: timeoutMs,
          windowsHide: true,
        },
        (error, stdout) => {
          if (!error) resolve({ exitCode: 0, stdout });
          // Orca reports its errors as JSON on stdout with a non-zero exit code.
          else if (typeof error.code === 'number') resolve({ exitCode: error.code, stdout });
          else reject(toAdapterError(error));
        },
      );
      child.stdin?.end();
    } catch (error) {
      // Some failures to start are thrown instead of passed to the callback.
      reject(toAdapterError(error as Partial<ExecFileException>));
    }
  });
