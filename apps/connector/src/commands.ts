import { setTimeout as sleep } from 'node:timers/promises';
import { AdapterError, effectOf } from '@crewboard/adapter-core';
import {
  CommandEnvelopeSchema,
  CommandResultSchema,
  PROTOCOL_VERSION,
  type CommandReceipt,
  type CommandResult,
  type CommandState,
} from '@crewboard/protocol';
import { invalidAnswer, nextCommand, RequestError, sendReceipt } from './client.js';
import { readConfig } from './config.js';
import { decide, narrow, type Decision } from './policy.js';
import { pause, retryDelay, type Session } from './session.js';
import type { JournalEntry } from './store.js';

// ADR-008 and "Comandos" in docs/protocol/README.md. An order is delivered at least once, and its
// effect happens at most once: what is not certain is reported as `unknown` and never repeated.

type Accepted = Extract<Decision, { accepted: true }>;

/** How an order ended, without what every receipt has. */
type Outcome =
  | { status: 'succeeded'; result: CommandResult }
  | { status: 'failed' | 'unknown'; error?: AdapterError };

const base = (
  leaseId: string,
): Pick<CommandReceipt, 'schemaVersion' | 'leaseId' | 'occurredAt'> => ({
  schemaVersion: PROTOCOL_VERSION,
  leaseId,
  occurredAt: new Date().toISOString(),
});

const NO_EFFECT = 'operation_failed';

function receiptOf(leaseId: string, outcome: Outcome): CommandReceipt {
  if (outcome.status === 'succeeded') return { ...base(leaseId), ...outcome };
  const code = outcome.error?.code;
  return outcome.status === 'failed'
    ? { ...base(leaseId), status: 'failed', code: code ?? NO_EFFECT }
    : { ...base(leaseId), status: 'unknown', ...(code && { code }) };
}

/** What the owner of the machine has to know about how an order ended. Empty if nothing. */
function noteOn(kind: string, receipt: CommandReceipt): string {
  const succeeded = receipt.status === 'succeeded';
  // Accepted by the runtime, which is not an answer of the agent nor proof that it stopped.
  if (kind === 'send_message') {
    if (succeeded) return ' Delivered. It does not mean that the agent has answered.';
    return receipt.status === 'unknown' ? ' It may have been delivered. It is not sent again.' : '';
  }
  if (kind === 'cancel_agent') {
    return succeeded || receipt.status === 'unknown' ? ' The agent may still be working.' : '';
  }
  if (receipt.status === 'unknown') {
    return ' The agent may have started. It is not launched again: look for it, and settle the run on the web.';
  }
  return receipt.status === 'succeeded' && !('externalSessionId' in receipt.result)
    ? ' The agent started, but its session was not identified: choose it on the web.'
    : '';
}

/** The server understood the receipt and will never take it. Anything else may be temporary. */
const isRefusal = ({ status, code }: RequestError): boolean =>
  code !== null && (status === 400 || status === 404 || status === 409 || status === 422);

/** Sends the receipt until there is an answer that `again` does not want to repeat. */
async function insist(
  { device, timing, signal }: Session,
  commandId: string,
  receipt: CommandReceipt,
  again: (error: RequestError) => boolean,
): Promise<CommandState> {
  for (let failures = 1; ; failures += 1) {
    try {
      return await device.call((address) => sendReceipt(address, commandId, receipt));
    } catch (error) {
      if (!(error instanceof RequestError) || signal.aborted || !again(error)) throw error;
      await pause(retryDelay(failures, timing), signal);
      if (signal.aborted) throw error;
    }
  }
}

/**
 * Reports what the journal has pending, before asking for more orders. After a crash, an order that
 * the server had accepted may have had its effect, and one that it had not, certainly did not.
 */
async function reportPending({ device, store, out, err }: Session): Promise<void> {
  for (const entry of store.unreportedCommands(device.hostId)) {
    let { receipt } = entry;
    if (!receipt) {
      const status = entry.accepted ? 'unknown' : 'failed';
      receipt = receiptOf(entry.leaseId, { status });
      store.saveCommand({ ...entry, stage: 'finished', receipt });
      const note = noteOn(entry.kind, receipt);
      out(`An order was interrupted: ${entry.kind} in ${entry.repositoryRef}, ${status}.${note}`);
    }
    const final = receipt;
    try {
      await device.call((address) => sendReceipt(address, entry.commandId, final));
    } catch (error) {
      if (!(error instanceof RequestError) || !isRefusal(error)) throw error;
      err(`The server did not take the result of an order (${final.status}): ${error.reason}.`);
    }
    store.markReported(entry.commandId);
  }
  store.purgeCommands();
}

async function callRuntime({ adapter, command }: Accepted): Promise<unknown> {
  const operationId = command.commandId;
  switch (command.kind) {
    case 'launch_agent': {
      const { runId, repositoryRef, agentType, taskTitle, taskInstructions } = command.payload;
      return adapter.launch?.({
        runId,
        repositoryRef,
        agentType,
        taskTitle,
        taskInstructions,
        operationId,
      });
    }
    case 'send_message': {
      const { externalSessionId, message } = command.payload;
      return adapter.sendMessage?.({ externalSessionId, message, operationId });
    }
    case 'cancel_agent':
      return adapter.cancel?.({
        externalSessionId: command.payload.externalSessionId,
        operationId,
      });
  }
}

/** Only what the contract defines as a success is one. */
function outcomeOf({ command: { kind } }: Accepted, returned: unknown): Outcome {
  const answer = (returned ?? {}) as Record<string, unknown>;
  const { outcome, externalSessionId, workspaceRef } = answer;
  const succeeded =
    kind === 'launch_agent'
      ? outcome === 'pending_discovery' ||
        (outcome === 'started' && externalSessionId !== undefined)
      : outcome === 'accepted';
  if (!succeeded) return { status: 'unknown' };
  const result = CommandResultSchema.safeParse(
    outcome === 'started' ? { kind, externalSessionId, workspaceRef } : { kind, workspaceRef },
  );
  return result.success
    ? { status: 'succeeded', result: result.data }
    : { status: 'unknown', error: new AdapterError('unexpected_response', 'unknown') };
}

/** The effect. Nothing that arrives after the time limit counts. */
async function perform(accepted: Accepted, limitMs: number): Promise<Outcome> {
  const limit = new AbortController();
  try {
    return await Promise.race([
      callRuntime(accepted).then(
        (returned) => outcomeOf(accepted, returned),
        (error: unknown): Outcome => ({
          status: effectOf(error) === 'none' ? 'failed' : 'unknown',
          ...(error instanceof AdapterError && { error }),
        }),
      ),
      sleep<Outcome>(
        limitMs,
        { status: 'unknown', error: new AdapterError('timeout', 'unknown') },
        { signal: limit.signal },
      ),
    ]);
  } finally {
    limit.abort();
  }
}

/**
 * The server sent again an order whose effect may have happened, which only a restored backup can
 * cause. The runtime is not called: it gets the saved result, with the new lease.
 */
async function repeatResult(
  session: Session,
  previous: JournalEntry,
  leaseId: string,
): Promise<void> {
  const again = (error: RequestError) => error.status === null;
  const steps: CommandReceipt[] = [
    { ...base(leaseId), status: 'acknowledged' },
    { ...base(leaseId), status: 'executing' },
  ];
  for (const step of steps) await insist(session, previous.commandId, step, again);
  const receipt: CommandReceipt = previous.receipt
    ? { ...previous.receipt, leaseId }
    : receiptOf(leaseId, { status: 'unknown' });
  session.store.saveCommand({ ...previous, leaseId, stage: 'finished', receipt });
}

/** Leaves the final receipt in the journal. `reportPending` sends it. */
async function handle(session: Session, received: unknown): Promise<void> {
  const { device, store, mode, adapters, timing, signal, out } = session;
  const { hostId } = device;
  const receivedAt = performance.now();
  // "unpair" and "control --off" also count for a connector that is already running.
  await device.assertStillPaired();
  const config = narrow(session.config, await readConfig(device.folder));

  const envelope = CommandEnvelopeSchema.safeParse(received);
  if (!envelope.success) throw invalidAnswer(200);
  const { commandId, leaseId, kind, leaseExpiresInMs } = envelope.data;
  const previous = store.command(commandId);
  if (previous?.accepted) return repeatResult(session, previous, leaseId);

  const decision = await decide(received, {
    mode,
    config,
    adapters,
    launchedIn: (launch) => store.launchedIn(hostId, launch),
    unlistedLaunches: (adapterType, sessions) => store.unlistedLaunches(adapterType, sessions),
  });
  if (!decision) throw invalidAnswer(200);
  if (!decision.accepted) {
    const { reason } = decision;
    store.saveCommand({
      commandId,
      hostId,
      leaseId,
      runId: null,
      kind,
      adapterType: null,
      repositoryRef: null,
      stage: 'finished',
      accepted: false,
      receipt: { ...base(leaseId), status: 'rejected', reason },
    });
    out(`Refused an order: ${reason}.`);
    return;
  }

  const { command, adapter, repositoryRef } = decision;
  // Without this the server gives the order again, so there is nothing to remember yet.
  await insist(
    session,
    commandId,
    { ...base(leaseId), status: 'acknowledged' },
    (error) => !isRefusal(error) && performance.now() - receivedAt < leaseExpiresInMs,
  );

  const entry: JournalEntry = {
    commandId,
    hostId,
    leaseId,
    runId: command.payload.runId,
    kind: command.kind,
    adapterType: adapter.id,
    repositoryRef,
    stage: 'intent',
    accepted: false,
    receipt: null,
  };
  store.saveCommand(entry);
  const permission = await insist(
    session,
    commandId,
    { ...base(leaseId), status: 'executing' },
    // Only a lost answer is asked for again. Any other one means no.
    (error) => error.status === null,
  ).catch((error: unknown) => {
    if (error instanceof RequestError) return null;
    throw error;
  });

  let outcome: Outcome = { status: 'failed' };
  const accepted = permission === 'executing' && !signal.aborted;
  if (accepted) {
    store.saveCommand({ ...entry, stage: 'accepted', accepted: true });
    // Not interrupted by Ctrl+C: its result would be lost.
    outcome = await perform(decision, timing.effectMs);
    session.activity.note(timing.idleMs);
  }
  const receipt = receiptOf(leaseId, outcome);
  store.saveCommand({ ...entry, stage: 'finished', accepted, receipt });
  const label = adapter.simulated ? ' (SIMULATED)' : '';
  const note = noteOn(command.kind, receipt);
  out(`Order ${command.kind} in ${repositoryRef}${label}: ${outcome.status}.${note}`);
}

/** One order at a time, and none while the result of another has not been reported. */
export async function commandLoop(session: Session): Promise<void> {
  const { device, timing, signal, err } = session;
  let failures = 0;
  while (!signal.aborted) {
    const startedAt = performance.now();
    let wait = 0;
    try {
      await reportPending(session);
      const received = await device.call(nextCommand);
      if (received === null) wait = timing.ordersMs - (performance.now() - startedAt);
      else await handle(session, received);
      failures = 0;
    } catch (error) {
      if (!(error instanceof RequestError)) throw error;
      if (signal.aborted) return;
      failures += 1;
      // Without an answer, the heartbeat already says that there is no connection.
      if (failures === 1 && error.status !== null) {
        err(`Orders cannot be received or answered: ${error.reason}. Trying again.`);
      }
      wait = retryDelay(failures, timing);
    }
    if (wait > 0) await pause(wait, signal);
  }
}
