import { execFile } from 'node:child_process';
import { chmod, mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ConnectorError, systemCode } from './errors.js';

const run = promisify(execFile);
const isWindows = process.platform === 'win32';

/** Full path: another program with the same name may come first in PATH, as Git's whoami does. */
async function runSystemTool(
  name: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const root = process.env.SystemRoot;
  if (!root) throw new ConnectorError('The SystemRoot environment variable is missing.');
  const { stdout } = await run(join(root, 'System32', name), args, {
    timeout: 30_000,
    windowsHide: true,
    ...(env && { env: { SystemRoot: root, ...env } }),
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

// Only .NET, with no cmdlet and no module loading: without the module cache of a user, looking for
// Get-Acl took more than 30 s on a machine with many modules (the Windows runner of the CI).
const READ_ACLS =
  "$ErrorActionPreference = 'Stop'; $PSModuleAutoLoadingPreference = 'None'; " +
  "foreach ($p in $env:CREWBOARD_PATHS.Split('|')) { " +
  '$item = if ([IO.Directory]::Exists($p)) { [IO.DirectoryInfo]::new($p) } else { [IO.FileInfo]::new($p) }; ' +
  "[Console]::Out.WriteLine($item.GetAccessControl('Access,Owner,Group').GetSecurityDescriptorSddlForm('Access,Owner,Group')) }";

/**
 * Owner and permissions of each path, in SDDL, which does not depend on the language of Windows.
 * icacls does not say who the owner is. The paths go in a variable, not in the command, and nothing
 * else of the environment does: the module path of another PowerShell would break this one.
 */
async function readAcls(paths: readonly string[]): Promise<string[]> {
  const output = await runSystemTool(
    'WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', READ_ACLS],
    { CREWBOARD_PATHS: paths.join('|') },
  );
  const acls = output.trim().split(/\r?\n/);
  if (acls.length !== paths.length) {
    throw new ConnectorError('Windows did not say who can read the folder of the connector.');
  }
  return acls;
}

/**
 * Nobody but the user, SYSTEM and Administrators, who can read everything anyway. The owner counts
 * too: they can change the permissions whenever they want.
 */
function onlyTrusted(sddl: string, sid: string, flagsAllowed: RegExp): boolean {
  const [, owner = '', flags = '', entries = ''] =
    /^O:(S-[\d-]+|[A-Z]{2})G:(?:S-[\d-]+|[A-Z]{2})D:([A-Z]*)((?:\([^()]*\))+)$/.exec(sddl) ?? [];
  // Without entries there is no list, which lets everybody in, or it could not be understood.
  if (entries === '' || !flagsAllowed.test(flags)) return false;
  const allowed = new Set([sid, 'SY', 'BA', ...(sid.endsWith('-500') ? ['LA'] : [])]);
  if (!allowed.has(owner)) return false;
  return [...entries.matchAll(/\(([^()]*)\)/g)].every(([, entry = '']) => {
    const [type, , , , , trustee = ''] = entry.split(';');
    return type === 'A' && allowed.has(trustee);
  });
}

/** For the folder: it must not inherit anything either. */
export const isPrivateAcl = (sddl: string, sid: string): boolean =>
  onlyTrusted(sddl, sid, /^(?:AR|AI)*P/);

async function isPrivatePosix(path: string): Promise<boolean> {
  const { mode, uid } = await stat(path);
  return (mode & 0o077) === 0 && uid === process.getuid?.();
}

export const isPrivateFolder = async (folder: string): Promise<boolean> =>
  isWindows
    ? isPrivateAcl((await readAcls([folder]))[0] ?? '', await currentSid())
    : isPrivatePosix(folder);

/** For the file: it inherits from the folder, but it can also have entries of its own. */
export const isPrivateFileAcl = (sddl: string, sid: string): boolean => onlyTrusted(sddl, sid, /^/);

/** The folder and the files in it. Together, because starting PowerShell takes a while. */
async function arePrivate(folder: string, files: readonly string[]): Promise<boolean> {
  if (!isWindows) return (await Promise.all([folder, ...files].map(isPrivatePosix))).every(Boolean);
  const [ofFolder = '', ...ofFiles] = await readAcls([folder, ...files]);
  const sid = await currentSid();
  return isPrivateAcl(ofFolder, sid) && ofFiles.every((sddl) => isPrivateFileAcl(sddl, sid));
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (systemCode(error) === 'ENOENT') return false;
    throw error;
  }
}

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

/**
 * Throws, and says how to fix it, if anybody else can read or change the folder, the credential or,
 * if there is one, the configuration.
 */
export async function assertPrivate(
  folder: string,
  credentials: string,
  config: string,
): Promise<void> {
  let isPrivate: boolean;
  const files = [credentials];
  try {
    if (await exists(config)) files.push(config);
    isPrivate = await arePrivate(folder, files);
  } catch (error) {
    if (error instanceof ConnectorError) throw error;
    throw new ConnectorError(`Could not check who can read ${folder} (${systemCode(error)}).`);
  }
  if (isPrivate) return;
  const fix = isWindows
    ? `icacls "${folder}" /setowner "*${await currentSid()}" /T, then ` +
      `icacls "${folder}" /reset /T, and then ` +
      `icacls "${folder}" /inheritance:r /grant:r "*${await currentSid()}:(OI)(CI)F"`
    : `chmod 700 "${folder}" && chmod 600 ${files.map((file) => `"${file}"`).join(' ')}`;
  throw new ConnectorError(
    `Other users may have read the credential in ${folder}, or changed what config.json allows. ` +
      'Look at "crewboard repositories". The safest is "crewboard unpair" and then "crewboard pair". ' +
      `To only close the access, as its owner: ${fix}`,
  );
}
