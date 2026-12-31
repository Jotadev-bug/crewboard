import { lstat, open, readFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import {
  PairResponseSchema,
  singleLineText,
  TimestampSchema,
  type PairResponse,
} from '@crewboard/protocol';
import { ConnectorError, systemCode } from './errors.js';
import { parseServer } from './server.js';

const CREDENTIALS_VERSION = 1;

const CredentialsSchema = PairResponseSchema.pick({
  orgId: true,
  hostId: true,
  deviceToken: true,
}).extend({ server: singleLineText(2_048), rotateAt: TimestampSchema });

export interface Credentials extends Pick<PairResponse, 'orgId' | 'hostId' | 'deviceToken'> {
  server: string;
  /** By the clock of this machine. */
  rotateAt: string;
}

export function connectorFolder(env: NodeJS.ProcessEnv): string {
  const custom = env.CREWBOARD_HOME;
  if (custom) {
    if (!isAbsolute(custom)) throw new ConnectorError('CREWBOARD_HOME must be an absolute path.');
    return resolve(custom);
  }
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA;
    if (!local || !isAbsolute(local)) {
      throw new ConnectorError('The LOCALAPPDATA environment variable is missing.');
    }
    return join(local, 'crewboard');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'crewboard');
  }
  const config = env.XDG_CONFIG_HOME;
  return join(config && isAbsolute(config) ? config : join(homedir(), '.config'), 'crewboard');
}

export const credentialsFile = (folder: string): string => join(folder, 'credentials.json');
const temporaryFile = (folder: string): string => `${credentialsFile(folder)}.tmp`;

const isMissing = (error: unknown): boolean => systemCode(error) === 'ENOENT';

/** True also if it cannot be used: whoever pairs again must first unpair. */
export async function hasCredentials(folder: string): Promise<boolean> {
  try {
    await lstat(credentialsFile(folder));
    return true;
  } catch (error) {
    // ENOTDIR: a parent is a file. Preparing the folder explains it.
    if (isMissing(error) || systemCode(error) === 'ENOTDIR') return false;
    throw new ConnectorError(`Could not look into ${folder} (${systemCode(error)}).`);
  }
}

/** Null if the file does not have the expected content. */
export async function readCredentials(folder: string): Promise<Credentials | null> {
  let text: string;
  try {
    text = await readFile(credentialsFile(folder), 'utf8');
  } catch (error) {
    if (isMissing(error)) {
      throw new ConnectorError('This machine is not paired. Run "crewboard pair" first.');
    }
    throw new ConnectorError(`Could not read ${credentialsFile(folder)} (${systemCode(error)}).`);
  }
  try {
    const content = JSON.parse(text) as { version?: unknown } | null;
    if (content?.version !== CREDENTIALS_VERSION) return null;
    const credentials = CredentialsSchema.parse(content);
    return { ...credentials, server: parseServer(credentials.server) };
  } catch {
    return null;
  }
}

/** Replaces the file in one step. The folder must already be private: the file inherits it. */
export async function writeCredentials(folder: string, credentials: Credentials): Promise<void> {
  const temporary = temporaryFile(folder);
  try {
    await rm(temporary, { force: true });
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(
        `${JSON.stringify({ version: CREDENTIALS_VERSION, ...credentials }, null, 2)}\n`,
      );
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, credentialsFile(folder));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new ConnectorError(`Could not save the credential (${systemCode(error)}).`);
  }
}

export async function deleteCredentials(folder: string): Promise<void> {
  try {
    await rm(temporaryFile(folder), { force: true });
    await rm(credentialsFile(folder), { force: true });
  } catch (error) {
    throw new ConnectorError(
      `Could not delete ${credentialsFile(folder)} (${systemCode(error)}). Delete it yourself.`,
    );
  }
}

/** Same as the server's. A longer one would get close to the 90 days that a token lasts. */
const MAX_ROTATION_MS = 30 * 24 * 60 * 60 * 1_000;

export const rotateAtFrom = (rotateAfterSeconds: number): string =>
  new Date(Date.now() + Math.min(rotateAfterSeconds * 1_000, MAX_ROTATION_MS)).toISOString();

/** Also true if the date is too far away: the clock was wrong when it was saved. */
export function isRotationDue(rotateAt: string): boolean {
  const remaining = Date.parse(rotateAt) - Date.now();
  return remaining <= 0 || remaining > MAX_ROTATION_MS;
}
