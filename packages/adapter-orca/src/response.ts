import { AdapterError, type AdapterErrorCode } from '@crewboard/adapter-core';
import { z } from 'zod';
import type { CommandOutput } from './process.js';

// Schemas cover only what the adapter uses: Zod drops the rest, including prompts and messages.

const EnvelopeSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
]);

export const StatusSchema = z.object({
  runtime: z.object({
    state: z.string(),
    reachable: z.boolean(),
    appVersion: z
      .string()
      .regex(/^\d[\w.+-]{0,63}$/)
      .optional(),
  }),
});

/** Rows stay unvalidated here so that an odd one does not invalidate the others. */
export const InventorySchema = z.object({
  worktrees: z.array(z.unknown()),
  hostScope: z.object({ hostIds: z.array(z.string()) }),
  truncated: z.boolean(),
});

export const HostedSchema = z.object({ hostId: z.string() });

export const WorktreeSchema = z.object({
  /** Contains an absolute path: it never leaves the adapter as is. */
  worktreeId: z.string().min(1),
  repoId: z.string().nullish(),
  path: z.string().nullish(),
  branch: z.string().nullish(),
  isMainWorktree: z.boolean().nullish(),
  agents: z.array(z.unknown()),
});

export const AgentSchema = z.object({
  /** Not always a UUID. */
  orcaSessionId: z.string().nullish(),
  agentType: z.string(),
  state: z.string(),
  mainAgent: z.object({ outcome: z.string().nullish() }).nullish(),
});

export type Inventory = z.infer<typeof InventorySchema>;
export type Worktree = z.infer<typeof WorktreeSchema>;

const ERROR_CODES = new Map<string, AdapterErrorCode>([
  ['runtime_unavailable', 'runtime_unreachable'],
  ['starting', 'runtime_unreachable'],
  ['graph_not_ready', 'runtime_unreachable'],
  ['incompatible_runtime', 'incompatible_version'],
  ['runtime_access_denied', 'permission_denied'],
]);

const unexpected = () => new AdapterError('unexpected_response', 'none');

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // The original error quotes the output.
    throw unexpected();
  }
}

/** Validated `result` of an answer. Throws `AdapterError` for anything that is not a clear success. */
export function parseResponse<T>(schema: z.ZodType<T>, { exitCode, stdout }: CommandOutput): T {
  const envelope = EnvelopeSchema.safeParse(parseJson(stdout));
  if (!envelope.success) throw unexpected();
  if (!envelope.data.ok) {
    const code = ERROR_CODES.get(envelope.data.error.code);
    throw code ? new AdapterError(code, 'none') : unexpected();
  }
  const result = schema.safeParse(envelope.data.result);
  if (!result.success || exitCode !== 0) throw unexpected();
  return result.data;
}
