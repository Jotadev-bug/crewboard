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

/**
 * What is needed to know whose row it is. It accepts any object: a row of a repository that is not
 * configured must be ignored even if the rest of it is invalid.
 */
export const PlacementSchema = z.object({
  hostId: z.string().optional().catch(undefined),
  repoId: z.string().optional().catch(undefined),
  path: z.string().optional().catch(undefined),
  isMainWorktree: z.boolean().catch(false),
  workspaceKind: z.string().optional().catch(undefined),
  agents: z.unknown().optional(),
});

/** Only for rows of configured repositories. */
export const WorktreeSchema = z.object({
  hostId: z.literal('local'),
  /** Contains an absolute path: it never leaves the adapter as is. */
  worktreeId: z.string().min(1),
  branch: z.string().nullish(),
  agents: z.array(z.unknown()),
});

export const AgentSchema = z.object({
  /** Not always a UUID. */
  orcaSessionId: z.string().nullish(),
  /** Null while Orca does not know it. */
  agentType: z.unknown().optional(),
  state: z.string(),
  mainAgent: z
    .object({
      /** Differs from the row's when subagents are still busy after the turn. */
      state: z.string().optional().catch(undefined),
      outcome: z.string().nullish(),
    })
    .nullish(),
  /** What a terminal program says about itself. Only a hint, so an odd one does not drop the row. */
  programStatus: z.object({ state: z.string() }).optional().catch(undefined),
  /** Only whether it is empty, which means no turn yet. Any text is dropped here. */
  prompt: z.literal('').optional().catch(undefined),
  /** Only in terminals. */
  hasLivePty: z.literal(true).optional().catch(undefined),
});

export type Agent = z.infer<typeof AgentSchema>;
export type Inventory = z.infer<typeof InventorySchema>;
export type Placement = z.infer<typeof PlacementSchema>;

const ERROR_CODES = new Map<string, AdapterErrorCode>([
  ['runtime_unavailable', 'runtime_unreachable'],
  ['starting', 'runtime_unreachable'],
  ['graph_not_ready', 'runtime_unreachable'],
  ['runtime_timeout', 'timeout'],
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
