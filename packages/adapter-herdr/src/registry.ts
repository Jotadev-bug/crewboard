import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { AdapterError } from '@crewboard/adapter-core';
import { z } from 'zod';

/** One launch. Never the title, the instructions or a message. */
const LaunchSchema = z.object({
  /** Also the name of the agent in Herdr and the id that is published. */
  name: z.string(),
  repositoryRef: z.string(),
  repositoryPath: z.string(),
  worktree: z.string(),
  branch: z.string(),
  paneId: z.string(),
  terminalId: z.string(),
  /** Exactly what the agent was started with: permissions and session. */
  args: z.array(z.string()),
  createdAt: z.number(),
  /** Seen at work, in its pane and with those arguments. */
  started: z.boolean(),
  /** When this adapter closed its pane. */
  closedAt: z.number().optional(),
  /** Whether a turn was under way then. */
  interrupted: z.boolean().optional(),
});
export type Launch = z.infer<typeof LaunchSchema>;

const FileSchema = z.object({ version: z.literal(1), launches: z.array(LaunchSchema) });
const MAX_LAUNCHES = 1_000;

/**
 * Which agents are ours. Everything is synchronous, so that a launch and a cancellation cannot
 * overwrite each other. A damaged file is an error: without it, nothing can be told to be ours.
 */
export function openRegistry(file: string) {
  const all = (): Launch[] => {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new AdapterError('operation_failed', 'none');
    }
    try {
      return FileSchema.parse(JSON.parse(text)).launches;
    } catch {
      throw new AdapterError('operation_failed', 'none');
    }
  };
  return {
    all,
    find: (name: string): Launch | undefined => all().find((launch) => launch.name === name),
    /** Adds it, or replaces the one with the same name. */
    save(launch: Launch): void {
      const launches = [...all().filter(({ name }) => name !== launch.name), launch];
      const text = JSON.stringify({ version: 1, launches: launches.slice(-MAX_LAUNCHES) });
      try {
        writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
      } catch {
        throw new AdapterError('operation_failed', 'none');
      }
    },
  };
}
