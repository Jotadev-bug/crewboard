import { readFileSync } from 'node:fs';
import type { AgentAdapter } from '@crewboard/adapter-core';
import { ConnectorVersionSchema } from '@crewboard/protocol';
import type { Config } from './config.js';

/** What a command needs from the process. Tests replace it. */
export interface Context {
  env: NodeJS.ProcessEnv;
  out: (text: string) => void;
  err: (text: string) => void;
  /** First line of the standard input. */
  readLine: () => Promise<string>;
  /** Aborted when the process is asked to stop. */
  signal: AbortSignal;
  /**
   * The runtimes to use. `folder` is the private one of the connector. Throws `ConnectorError` if
   * the configuration does not suit them.
   */
  createAdapters: (config: Config, folder: string) => AgentAdapter[];
}

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: unknown;
};

export const CONNECTOR_VERSION = ConnectorVersionSchema.parse(manifest.version);
