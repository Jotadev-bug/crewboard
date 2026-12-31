import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ConnectorError, systemCode } from './errors.js';

const run = promisify(execFile);
const isWindows = process.platform === 'win32';

/** Full path: another program with the same name may come first in PATH, as Git's whoami does. */
async function runSystemTool(name: string, args: readonly string[]): Promise<string> {
  const root = process.env.SystemRoot;
  if (!root) throw new ConnectorError('The SystemRoot environment variable is missing.');
  const { stdout } = await run(join(root, 'System32', name), args, {
    timeout: 30_000,
    windowsHide: true,
  });
  return stdout;
}

let knownSid: string | undefined;

async function currentSid(): Promise<string> {
  if (knownSid !== undefined) return knownSid;
  const output = await runSystemTool('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const sid = /"(S-1-[\d-]+)"\s*$/.exec(output)?.[1];
  if (sid === undefined) throw new ConnectorError('Windows did not say who the current user is.');
  knownSid = sid;
  return sid;
}

/** In SDDL, which does not depend on the language of Windows, unlike what icacls prints. */
async function readAcl(path: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'crewboard-acl-'));
  try {
    const file = join(folder, 'acl.txt');
    await runSystemTool('icacls.exe', [path, '/save', file]);
    return await readFile(file, 'utf16le');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Nobody but the user, SYSTEM and Administrators, who can read everything anyway. */
function onlyTrusted(saved: string, sid: string, flagsAllowed: RegExp): boolean {
  const [, flags = '', entries = ''] = /^D:([A-Z]*)((?:\([^()]*\))+)\s*$/m.exec(saved) ?? [];
  // Without entries there is no list, which lets everybody in, or it could not be understood.
  if (entries === '' || !flagsAllowed.test(flags)) return false;
  const allowed = new Set([sid, 'SY', 'BA', ...(sid.endsWith('-500') ? ['LA'] : [])]);
  return [...entries.matchAll(/\(([^()]*)\)/g)].every(([, entry = '']) => {
    const [type, , , , , trustee = ''] = entry.split(';');
    return type === 'A' && allowed.has(trustee);
  });
}

/** For the folder: it must not inherit anything either. */
export const isPrivateAcl = (saved: string, sid: string): boolean =>
  onlyTrusted(saved, sid, /^(?:AR|AI)*P/);

async function isPrivatePosix(path: string): Promise<boolean> {
  const { mode, uid } = await stat(path);
  return (mode & 0o077) === 0 && uid === process.getuid?.();
}

const isPrivateFolder = async (folder: string): Promise<boolean> =>
  isWindows ? isPrivateAcl(await readAcl(folder), await currentSid()) : isPrivatePosix(folder);

/** For the file: it inherits from the folder, but it can also have entries of its own. */
export const isPrivateFileAcl = (saved: string, sid: string): boolean =>
  onlyTrusted(saved, sid, /^/);

const isPrivateFile = async (file: string): Promise<boolean> =>
  isWindows ? isPrivateFileAcl(await readAcl(file), await currentSid()) : isPrivatePosix(file);

async function protect(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  // Changing the permissions of a folder with other things in it could break them.
  const isEmpty = (await readdir(folder)).length === 0;
  if (!isEmpty && !(await isPrivateFolder(folder))) {
    throw new ConnectorError(
      `${folder} already has files and others may read it. Set CREWBOARD_HOME to an empty folder.`,
    );
  }
  if (isWindows) {
    const grant = `*${await currentSid()}:(OI)(CI)F`;
    // The other command only removes what is inherited, and a new folder may already have explicit
    // entries. This one lets the inherited ones in for a moment, so only while there is nothing.
    if (isEmpty) await runSystemTool('icacls.exe', [folder, '/reset']);
    await runSystemTool('icacls.exe', [folder, '/inheritance:r', '/grant:r', grant]);
  } else {
    await chmod(folder, 0o700);
  }
  // Some file systems ignore permissions without failing.
  if (!(await isPrivateFolder(folder))) {
    throw new ConnectorError(
      `Other users could read ${folder}. Set CREWBOARD_HOME to another one.`,
    );
  }
}

/** Creates the folder if needed and leaves it readable only by the current user, or throws. */
export async function preparePrivateFolder(folder: string): Promise<void> {
  try {
    await protect(folder);
  } catch (error) {
    if (error instanceof ConnectorError) throw error;
    throw new ConnectorError(`Could not protect ${folder} (${systemCode(error)}).`);
  }
}

/** Throws, and says how to fix it, if anybody else can read the folder or the file inside it. */
export async function assertPrivate(folder: string, file: string): Promise<void> {
  let isPrivate: boolean;
  try {
    isPrivate = (await isPrivateFolder(folder)) && (await isPrivateFile(file));
  } catch (error) {
    if (error instanceof ConnectorError) throw error;
    throw new ConnectorError(`Could not check who can read ${folder} (${systemCode(error)}).`);
  }
  if (isPrivate) return;
  const fix = isWindows
    ? `icacls "${folder}" /reset /T, and then ` +
      `icacls "${folder}" /inheritance:r /grant:r "*${await currentSid()}:(OI)(CI)F"`
    : `chmod 700 "${folder}" && chmod 600 "${file}"`;
  throw new ConnectorError(
    `Other users may have read the credential in ${folder}. The safest is "crewboard unpair" and ` +
      `then "crewboard pair". To only close the access, as its owner: ${fix}`,
  );
}
