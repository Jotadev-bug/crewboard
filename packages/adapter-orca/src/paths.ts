import { posix, win32 } from 'node:path';

const DRIVE = /^[a-z]:[\\/]/i;
/** `\\server\share`, but not the device paths `\\?\` and `\\.\`. */
const SHARE = /^[\\/]{2}(?![?.][\\/])[^\\/]+[\\/]+[^\\/]/;

/** Full path that does not name another machine. A mapped network drive cannot be told apart. */
export const isLocalPath = (path: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' ? DRIVE.test(path) : posix.isAbsolute(path);

/**
 * Form in which two spellings of the same path are equal, or undefined if it is not a full path: on
 * Windows, `\demo` depends on the current drive. It does not touch the disk, so links are not
 * followed. A missed match only hides a repository.
 */
export function pathKey(path: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== 'win32') return posix.isAbsolute(path) ? posix.resolve(path) : undefined;
  if (DRIVE.test(path)) return win32.resolve(path).toLowerCase();
  // A share can be case-sensitive, as those of WSL are.
  return SHARE.test(path) ? win32.resolve(path) : undefined;
}
