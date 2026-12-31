import { readFileSync } from 'node:fs';
import { ConnectorVersionSchema } from '@crewboard/protocol';

/** What a command needs from the process. Tests replace it. */
export interface Context {
  env: NodeJS.ProcessEnv;
  out: (text: string) => void;
  err: (text: string) => void;
  /** First line of the standard input. */
  readLine: () => Promise<string>;
  /** Aborted when the process is asked to stop. */
  signal: AbortSignal;
}

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: unknown;
};

export const CONNECTOR_VERSION = ConnectorVersionSchema.parse(manifest.version);
