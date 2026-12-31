import { commands, hosts, runs } from '@crewboard/database';
import {
  canTransitionCommand,
  COMMAND_LEASE_SECONDS,
  type CommandReceipt,
  type CommandState,
  EXECUTION_LEASE_SECONDS,
  isTerminalRunState,
  type LeasedCommand,
  PROTOCOL_VERSION,
} from '@crewboard/protocol';
import {
  aliasedTable,
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { type Db, inTransaction, type Queryable, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import type { Listener } from '../events/listener.js';
import { type Actor, type NewEvent, recordEvents } from '../events/record.js';
import { checkDevice, type Device, lockDevice } from '../hosts/devices.js';
import { followSessions } from './following.js';
import { changeRun, commandEvent } from './states.js';

/** How long `commands/next` waits for a command. */
export const CLAIM_WAIT_MS = 20_000;

/** The time now, not when the transaction started: it may have waited for a lock. */
const clock = sql`clock_timestamp()`;
const secondsFromNow = (seconds: number) => sql`${clock} + make_interval(secs => ${seconds})`;

/** The oldest one that this host can take. Of each run, only one is in its hands at a time. */
async function findNext(db: Queryable, { orgId, hostId }: Device) {
  const other = aliasedTable(commands, 'other');
  const [next] = await db
    .select({ id: commands.id, runId: commands.runId })
    .from(commands)
    .innerJoin(hosts, and(eq(hosts.orgId, commands.orgId), eq(hosts.id, commands.hostId)))
    .where(
      and(
        eq(commands.orgId, orgId),
        eq(commands.hostId, hostId),
        eq(hosts.mode, 'control'),
        eq(commands.state, 'queued'),
        gt(commands.expiresAt, clock),
        notExists(
          db
            .select({ id: other.id })
            .from(other)
            .where(
              and(
                eq(other.orgId, commands.orgId),
                eq(other.hostId, commands.hostId),
                eq(other.runId, commands.runId),
                inArray(other.state, ['leased', 'acknowledged', 'executing']),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(commands.createdAt), asc(commands.id))
    .limit(1);
  return next;
}

/** Of these hosts, those with something to look at: a command, or that they were revoked. */
async function findHostsWithNews(db: Db, orgId: string, hostIds: string[]): Promise<string[]> {
  const waiting = db
    .select({ id: commands.id })
    .from(commands)
    .where(
      and(
        eq(commands.orgId, hosts.orgId),
        eq(commands.hostId, hosts.id),
        eq(commands.state, 'queued'),
        gt(commands.expiresAt, clock),
      ),
    );
  const rows = await db
    .select({ id: hosts.id })
    .from(hosts)
    .where(
      and(
        eq(hosts.orgId, orgId),
        inArray(hosts.id, hostIds),
        or(isNotNull(hosts.revokedAt), exists(waiting)),
      ),
    );
  return rows.map(({ id }) => id);
}

/** The run first, as in `organizations/locks.ts`. The device is already locked. */
async function lockCommand(
  tx: Tx,
  { orgId, hostId }: Device,
  { id, runId }: { id: string; runId: string },
) {
  const [run] = await tx
    .select()
    .from(runs)
    .where(and(eq(runs.orgId, orgId), eq(runs.id, runId)))
    .for('no key update');
  const [row] = await tx
    .select({ command: commands, leaseEnded: sql<boolean>`${commands.leaseUntil} <= ${clock}` })
    .from(commands)
    .where(and(eq(commands.orgId, orgId), eq(commands.hostId, hostId), eq(commands.id, id)))
    .for('no key update');
  if (!run || !row) throw new Error('A command lacks its run');
  return { run, ...row };
}

const CHAIN: readonly CommandState[] = ['queued', 'leased', 'acknowledged', 'executing'];
/** Every result comes after `executing`. */
const stepOf = (state: CommandState) => {
  const step = CHAIN.indexOf(state);
  return step === -1 ? CHAIN.length : step;
};

/** False if the receipt says nothing new. The rows of docs/protocol/README.md, in that order. */
function brings(
  command: typeof commands.$inferSelect,
  leaseEnded: boolean,
  { leaseId, status }: CommandReceipt,
): boolean {
  const { state } = command;
  if (command.leaseId !== leaseId.toLowerCase()) throw new ApiError('lease_lost');
  const isFinal = status !== 'acknowledged' && status !== 'executing';
  if (!isFinal && leaseEnded) throw new ApiError('lease_lost');
  if (state === status) return false;
  if (state === 'expired' || state === 'rejected') throw new ApiError('receipt_conflict');
  if (stepOf(status) < stepOf(state)) return false;
  // Also when the lease ended: a result is evidence.
  if (canTransitionCommand(state, status)) return true;
  throw new ApiError(stepOf(state) === CHAIN.length ? 'receipt_conflict' : 'invalid_transition');
}

/** What is kept of a final receipt. Never what the runtime wrote. */
function resultOf(receipt: CommandReceipt): Record<string, unknown> | undefined {
  switch (receipt.status) {
    case 'acknowledged':
    case 'executing':
      return undefined;
    case 'succeeded': {
      if (receipt.result.kind !== 'launch_agent') return {};
      const { externalSessionId, workspaceRef } = receipt.result;
      return {
        ...(externalSessionId !== undefined && { externalSessionId }),
        ...(workspaceRef !== undefined && { workspaceRef }),
      };
    }
    case 'rejected':
      return { reason: receipt.reason };
    default:
      return receipt.code === undefined ? {} : { reason: receipt.code };
  }
}

/** Where a launch takes its run. `succeeded` waits for the session, in `following.ts`. */
const RUN_STATE_OF = {
  executing: 'STARTING',
  failed: 'FAILED',
  rejected: 'REJECTED',
  unknown: 'UNKNOWN',
} as const;

interface Waiter {
  orgId: string;
  wake: () => void;
  /** Answers it without a command. */
  dismiss: () => void;
}

export type CommandQueue = ReturnType<typeof createCommandQueue>;

/** What a connector does with the commands of its host (ADR-008). */
export function createCommandQueue(db: Db, listener: Listener, waitMs = CLAIM_WAIT_MS) {
  const closing = new AbortController();
  /** By host, which has a single connector: a second request means that the first was lost. */
  const waiters = new Map<string, Waiter>();
  /** Organizations being looked at. True if something else has happened meanwhile. */
  const looking = new Map<string, boolean>();

  /** One query per organization and burst of events, instead of one for each host that waits. */
  async function wakeHosts(orgId: string): Promise<void> {
    if (looking.has(orgId)) {
      looking.set(orgId, true);
      return;
    }
    try {
      do {
        looking.set(orgId, false);
        const asked = [...waiters].filter(([, waiter]) => waiter.orgId === orgId);
        if (asked.length === 0) return;
        const hostIds = asked.map(([hostId]) => hostId);
        // If it cannot be known, each one looks for itself, and fails if it has to.
        const awake = await findHostsWithNews(db, orgId, hostIds).catch(() => hostIds);
        for (const hostId of awake) waiters.get(hostId)?.wake();
      } while (looking.get(orgId));
    } finally {
      looking.delete(orgId);
    }
  }

  const unsubscribe = listener.subscribe((orgId) => {
    const orgIds = orgId === undefined ? [...waiters.values()].map((w) => w.orgId) : [orgId];
    for (const id of new Set(orgIds)) void wakeHosts(id);
  });

  /** Leases the next command, if there is one. */
  async function claim(device: Device): Promise<LeasedCommand | undefined> {
    // Without locking: most of the times there is nothing.
    await checkDevice(db, device);
    if (!(await findNext(db, device))) return undefined;
    const { orgId, hostId } = device;
    return inTransaction(db, async (tx) => {
      await lockDevice(tx, device);
      for (;;) {
        const next = await findNext(tx, device);
        if (!next) return undefined;
        const { run, command } = await lockCommand(tx, device, next);
        // Removing whoever asked for it cancels it without locking the host.
        if (command.state !== 'queued') continue;
        const leaseId = randomUUID();
        await tx
          .update(commands)
          .set({ state: 'leased', leaseId, leaseUntil: secondsFromNow(COMMAND_LEASE_SECONDS) })
          .where(and(eq(commands.orgId, orgId), eq(commands.id, command.id)));
        const events = [commandEvent(command.id, run.id, 'leased')];
        if (command.kind === 'launch_agent' && run.state === 'QUEUED') {
          events.push(await changeRun(tx, run, 'DISPATCHED'));
        }
        await recordEvents(tx, orgId, { kind: 'host', id: hostId }, events);
        return {
          schemaVersion: PROTOCOL_VERSION,
          commandId: command.id,
          leaseId,
          leaseExpiresInMs: COMMAND_LEASE_SECONDS * 1000,
          kind: command.kind,
          payload: command.payload,
          // It is validated when it is sent.
        } as LeasedCommand;
      }
    });
  }

  return {
    /**
     * Waits for a command without holding a connection. Undefined if there was none in time, or if
     * the same host asks again meanwhile.
     */
    async next(device: Device, gone: AbortSignal): Promise<LeasedCommand | undefined> {
      const dismissed = new AbortController();
      const stop = AbortSignal.any([gone, closing.signal, dismissed.signal]);
      const deadline = performance.now() + waitMs;
      let hasNews = false;
      let wake = () => {};
      // Before looking: what happens from now on is heard.
      const waiter: Waiter = {
        orgId: device.orgId,
        wake: () => {
          hasNews = true;
          wake();
        },
        dismiss: () => dismissed.abort(),
      };
      waiters.get(device.hostId)?.dismiss();
      waiters.set(device.hostId, waiter);
      const onStop = () => wake();
      stop.addEventListener('abort', onStop);
      try {
        for (;;) {
          listener.ensure();
          if (stop.aborted) return undefined;
          hasNews = false;
          const command = await claim(device);
          const left = deadline - performance.now();
          if (command || left <= 0) return command;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, left);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
            // While it was looking.
            if (hasNews || stop.aborted) wake();
          });
        }
      } finally {
        if (waiters.get(device.hostId) === waiter) waiters.delete(device.hostId);
        stop.removeEventListener('abort', onStop);
      }
    },

    /** Those who wait get no command. */
    close(): void {
      unsubscribe();
      closing.abort();
    },

    /** Saves a receipt and returns the state of the command. Sending it again changes nothing. */
    async report(
      device: Device,
      commandId: string,
      receipt: CommandReceipt,
    ): Promise<CommandState> {
      const { orgId, hostId } = device;
      const { status } = receipt;
      return inTransaction(db, async (tx) => {
        await lockDevice(tx, device);
        const [found] = await tx
          .select({ id: commands.id, runId: commands.runId, kind: commands.kind })
          .from(commands)
          .where(
            and(eq(commands.orgId, orgId), eq(commands.hostId, hostId), eq(commands.id, commandId)),
          );
        if (!found) throw new ApiError('not_found');
        if (status === 'succeeded' && receipt.result.kind !== found.kind) {
          throw new ApiError('validation_failed');
        }
        const { run, command, leaseEnded } = await lockCommand(tx, device, found);
        if (!brings(command, leaseEnded, receipt)) return command.state;

        const result = resultOf(receipt);
        await tx
          .update(commands)
          .set({
            state: status,
            ...(status === 'executing' && { leaseUntil: secondsFromNow(EXECUTION_LEASE_SECONDS) }),
            ...(result && { result }),
          })
          .where(and(eq(commands.orgId, orgId), eq(commands.id, commandId)));

        const events: NewEvent[] = [commandEvent(commandId, run.id, status)];
        if (command.kind === 'launch_agent') {
          if (status === 'succeeded') {
            events.push(...(await followSessions(tx, run)));
          } else if (status !== 'acknowledged') {
            const state = RUN_STATE_OF[status];
            // A late receipt does not reopen a run that a person has closed.
            if (!isTerminalRunState(run.state)) events.push(await changeRun(tx, run, state));
          }
        }
        const actor: Actor = { kind: 'host', id: hostId };
        await recordEvents(tx, orgId, actor, events);
        return status;
      });
    },
  };
}
