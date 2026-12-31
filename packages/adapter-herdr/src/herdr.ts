import { AdapterError, type AdapterErrorCode } from '@crewboard/adapter-core';
import { z } from 'zod';
import type { CommandOutput, RunCommand } from './process.js';

// Schemas cover only what the adapter uses: Zod drops the rest, including the titles of terminals.

const StatusSchema = z.object({
  server: z.object({
    running: z.boolean(),
    version: z
      .string()
      .regex(/^\d[\w.+-]{0,63}$/)
      .nullable(),
    compatible: z.boolean().nullable(),
  }),
});

const AgentSchema = z.object({
  /** Only agents started with a name have one. */
  name: z.string().optional(),
  agent: z.string().nullish(),
  agent_status: z.string(),
  pane_id: z.string(),
  terminal_id: z.string(),
});
export type HerdrAgent = z.infer<typeof AgentSchema>;

const ErrorSchema = z.object({ error: z.object({ code: z.string() }) });
const AgentListSchema = z.object({ agents: z.array(z.unknown()) });
const AgentInfoSchema = z.object({ agent: AgentSchema });
const WorkspaceSchema = z.object({
  root_pane: z.object({
    // They are passed as arguments: they must not look like an option.
    pane_id: z.string().regex(/^[A-Za-z0-9][\w:.-]{0,63}$/),
    terminal_id: z.string().min(1).max(128),
  }),
});
const ProcessInfoSchema = z.object({
  process_info: z.object({
    foreground_processes: z.array(z.object({ argv: z.array(z.string()).nullish() })),
  }),
});

const ERROR_CODES = new Map<string, AdapterErrorCode>([
  ['server_not_running', 'runtime_unreachable'],
  ['agent_not_found', 'session_not_found'],
  ['pane_not_found', 'session_not_found'],
]);

/** An answer of Herdr that is an error. Its message is dropped: it contains paths. */
export class HerdrRefusal extends Error {
  readonly code: string;
  constructor(code: string) {
    super('Herdr refused the request');
    this.code = code;
  }
}

export const refusedWith = (error: unknown, ...codes: string[]): boolean =>
  error instanceof HerdrRefusal && codes.includes(error.code);

/** For an operation that did nothing. */
export function withoutEffect(error: unknown): AdapterError {
  if (error instanceof HerdrRefusal) {
    return new AdapterError(ERROR_CODES.get(error.code) ?? 'operation_failed', 'none');
  }
  return new AdapterError(
    error instanceof AdapterError ? error.code : 'unexpected_response',
    'none',
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // The original error quotes the output.
    throw new AdapterError('unexpected_response', 'unknown');
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AdapterError('unexpected_response', 'unknown');
  return parsed.data;
}

function answerOf({ exitCode, stdout, stderr }: CommandOutput): unknown {
  if (exitCode === 0) return parseJson(stdout);
  throw new HerdrRefusal(parse(ErrorSchema, parseJson(stderr.trim() || stdout)).error.code);
}

const READ_MS = 3_000;
const LIST_MS = 10_000;
const CHANGE_MS = 5_000;
/** How long Herdr waits for the agent, and how long this waits for Herdr. */
const START_MS = 15_000;

/**
 * The commands of Herdr that the adapter uses, and no others. Every method rejects with
 * `HerdrRefusal` or `AdapterError`. No text that came from the server is ever an argument.
 */
export function herdrCli(run: RunCommand, executable: string) {
  const call = async <T>(
    schema: z.ZodType<T>,
    timeoutMs: number,
    ...args: string[]
  ): Promise<T> => {
    const answer = parse(
      z.object({ result: z.unknown() }),
      answerOf(await run(executable, args, timeoutMs)),
    );
    return parse(schema, answer.result);
  };
  return {
    status: async () =>
      parse(StatusSchema, answerOf(await run(executable, ['status', '--json'], LIST_MS))).server,

    /** `invalid` is how many rows could not be understood. */
    async agents(): Promise<{ agents: HerdrAgent[]; invalid: number }> {
      const { agents: rows } = await call(AgentListSchema, LIST_MS, 'agent', 'list');
      const agents = rows.flatMap((row) => {
        const parsed = AgentSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      });
      return { agents, invalid: rows.length - agents.length };
    },

    agent: async (name: string): Promise<HerdrAgent> =>
      (await call(AgentInfoSchema, READ_MS, 'agent', 'get', name)).agent,

    /** Arguments of the programs in the foreground of a pane, without the program itself. */
    argumentsIn: async (paneId: string): Promise<string[][]> =>
      (
        await call(ProcessInfoSchema, READ_MS, 'pane', 'process-info', '--pane', paneId)
      ).process_info.foreground_processes.map(({ argv }) => argv?.slice(1) ?? []),

    createWorkspace: async (cwd: string, label: string) =>
      (
        await call(
          WorkspaceSchema,
          CHANGE_MS,
          ...['workspace', 'create', '--cwd', cwd, '--label', label, '--no-focus'],
        )
      ).root_pane,

    startClaude: (name: string, paneId: string, args: readonly string[]) =>
      call(
        z.unknown(),
        START_MS + 2_000,
        ...['agent', 'start', name, '--kind', 'claude', '--pane', paneId],
        ...['--timeout', String(START_MS), '--', ...args],
      ),

    prompt: (name: string, sentence: string) =>
      call(z.unknown(), CHANGE_MS, 'agent', 'prompt', name, sentence),

    closePane: (paneId: string) => call(z.unknown(), CHANGE_MS, 'pane', 'close', paneId),

    /** False only if Herdr says that it does not exist. */
    async paneExists(paneId: string): Promise<boolean> {
      try {
        await call(z.unknown(), READ_MS, 'pane', 'get', paneId);
        return true;
      } catch (error) {
        if (refusedWith(error, 'pane_not_found')) return false;
        throw error;
      }
    },
  };
}
