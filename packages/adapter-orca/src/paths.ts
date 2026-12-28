import { posix, win32 } from 'node:path';

/** On Windows it must include the drive or share: `\demo` depends on the current drive. */
export const isFullPath = (path: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' ? /^([a-z]:[\\/]|[\\/]{2})/i.test(path) : posix.isAbsolute(path);

/**
 * Form in which two spellings of the same path are equal, or undefined if it is not a full path.
 * It does not touch the disk, so links are not followed. A missed match only hides a repository.
 */
export function pathKey(path: string, platform: NodeJS.Platform): string | undefined {
  if (!isFullPath(path, platform)) return undefined;
  return platform === 'win32' ? win32.resolve(path).toLowerCase() : posix.resolve(path);
}
