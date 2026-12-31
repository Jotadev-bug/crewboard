import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CommandReceiptSchema,
  SessionInventorySchema,
  type CommandReceipt,
  type RuntimeSession,
  type SessionInventory,
} from '@crewboard/protocol';
import { ConnectorError, systemCode } from './errors.js';

const SCHEMA_VERSION = 2;
/** SQLITE_BUSY */
const BUSY = 5;
const KEPT_AFTER_DELIVERY_MS = 30 * 24 * 60 * 60 * 1_000;
/** A launch that is not listed counts as an agent at work for this long. Listing takes seconds. */
const UNLISTED_LAUNCH_MS = 15 * 60 * 1_000;

/** Only the last snapshot of each adapter: a newer one makes the others useless (ADR-009). */
const INVENTORIES = `
  CREATE TABLE inventories (
    host_id TEXT NOT NULL,
    adapter_type TEXT NOT NULL,
    epoch TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    inventory TEXT NOT NULL,
    delivered INTEGER NOT NULL CHECK (delivered IN (0, 1)),
    PRIMARY KEY (host_id, adapter_type)
  ) STRICT;
`;

/** The journal of the orders. It never has the title, the instructions or the message (ADR-008). */
const COMMANDS = `
  CREATE TABLE commands (
    command_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    lease_id TEXT NOT NULL,
    run_id TEXT,
    kind TEXT NOT NULL,
    adapter_type TEXT,
    repository_ref TEXT,
    stage TEXT NOT NULL CHECK (stage IN ('intent', 'accepted', 'finished')),
    accepted INTEGER NOT NULL CHECK (accepted IN (0, 1)),
    receipt TEXT CHECK (stage <> 'finished' OR receipt IS NOT NULL),
    delivered INTEGER NOT NULL CHECK (delivered IN (0, 1)),
    updated_at INTEGER NOT NULL
  ) STRICT;
`;

export interface JournalEntry {
  commandId: string;
  hostId: string;
  leaseId: string;
  /** Null, like the adapter and the repository, if the order was refused. */
  runId: string | null;
  kind: string;
  adapterType: string | null;
  repositoryRef: string | null;
  /**
   * `intent`: about to ask for permission. `accepted`: the server gave it, so the runtime may have
   * been called. `finished`: there is a final receipt.
   */
  stage: 'intent' | 'accepted' | 'finished';
  /** Whether it went through `accepted`. If not, it is certain that there was no effect. */
  accepted: boolean;
  receipt: CommandReceipt | null;
}

type Row = Record<string, unknown>;

const textOrNull = (value: unknown): string | null => (value === null ? null : String(value));

const toEntry = (row: Row): JournalEntry => ({
  commandId: String(row['command_id']),
  hostId: String(row['host_id']),
  leaseId: String(row['lease_id']),
  runId: textOrNull(row['run_id']),
  kind: String(row['kind']),
  adapterType: textOrNull(row['adapter_type']),
  repositoryRef: textOrNull(row['repository_ref']),
  stage: row['stage'] as JournalEntry['stage'],
  accepted: row['accepted'] === 1,
  receipt:
    row['receipt'] === null ? null : CommandReceiptSchema.parse(JSON.parse(String(row['receipt']))),
});

export interface Snapshot {
  epoch: string;
  sequence: number;
  inventory: SessionInventory;
  delivered: boolean;
}

const stateFile = (folder: string): string => join(folder, 'state.db');

/** What was published belongs to the host that is being unpaired. */
export function clearStore(folder: string): void {
  if (!existsSync(stateFile(folder))) return;
  const store = openStore(folder);
  try {
    store.clear();
  } finally {
    store.close();
  }
}

/**
 * Only one connector can accept orders on this machine. SQLite holds the lock, so that it ends with
 * the process, however it ends. Returns how to release it.
 */
export function lockControl(folder: string): () => void {
  const db = new DatabaseSync(join(folder, 'control.lock'), { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    const { errcode } = error as { errcode?: number };
    throw new ConnectorError(
      errcode === BUSY
        ? 'Another "crewboard start --control" is already running.'
        : `Could not use control.lock (SQLite error ${errcode ?? systemCode(error)}).`,
    );
  }
  return () => db.close();
}

export type Store = ReturnType<typeof openStore>;

/** Its folder must already be private: SQLite creates more files next to this one. */
export function openStore(folder: string) {
  const file = stateFile(folder);

  function attempt<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      const detail = (error as { errcode?: number }).errcode ?? systemCode(error);
      throw new ConnectorError(
        `Could not use ${file} (SQLite error ${detail}). If it is damaged, delete it: it will be created again.`,
      );
    }
  }

  const db = attempt(() => {
    const opened = new DatabaseSync(file, { timeout: 5_000 });
    try {
      opened.exec('BEGIN IMMEDIATE');
      const version = opened.prepare('PRAGMA user_version').get()?.['user_version'];
      if (typeof version !== 'number' || version > SCHEMA_VERSION) {
        throw new ConnectorError(`${file} was created by a newer version of Crewboard.`);
      }
      if (version < 1) opened.exec(INVENTORIES);
      if (version < 2) opened.exec(COMMANDS);
      opened.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      opened.exec('COMMIT');
      return opened;
    } catch (error) {
      opened.close();
      throw error;
    }
  });

  // Only in memory: after a restart, a launch that ended and is no longer listed counts until it expires.
  const ended = new Set<string>();
  const keyOf = (adapterType: string, externalId: string) => `${adapterType} ${externalId}`;

  return {
    /** Remembers which sessions had ended when they were last listed. */
    noteEnds(adapterType: string, sessions: readonly RuntimeSession[]): void {
      for (const { externalId, state } of sessions) {
        const key = keyOf(adapterType, externalId);
        if (state === 'done' || state === 'failed') ended.add(key);
        else ended.delete(key);
      }
    },

    /**
     * Recent launches that happened, or may have, whose session is not among these and was not seen
     * to end. Without the id of its session, a launch counts even if it is listed.
     */
    unlistedLaunches(
      adapterType: string,
      sessions: readonly Pick<RuntimeSession, 'externalId'>[],
      now = Date.now(),
    ): number {
      const listed = new Set(sessions.map(({ externalId }) => externalId));
      const rows = attempt(() =>
        db
          .prepare(
            `SELECT json_extract(receipt, '$.result.externalSessionId') AS session FROM commands
              WHERE kind = 'launch_agent' AND adapter_type = ? AND accepted = 1 AND updated_at > ?
                AND (receipt IS NULL
                  OR json_extract(receipt, '$.status') IN ('succeeded', 'unknown'))`,
          )
          .all(adapterType, now - UNLISTED_LAUNCH_MS),
      );
      return rows.filter(({ session }) => {
        const externalId = textOrNull(session);
        return (
          externalId === null ||
          (!listed.has(externalId) && !ended.has(keyOf(adapterType, externalId)))
        );
      }).length;
    },

    /** Null if there is none. */
    last(hostId: string, adapterType: string): Snapshot | null {
      const row = attempt(() =>
        db
          .prepare('SELECT * FROM inventories WHERE host_id = ? AND adapter_type = ?')
          .get(hostId, adapterType),
      );
      if (!row) return null;
      return attempt(() => ({
        epoch: String(row['epoch']),
        sequence: Number(row['sequence']),
        inventory: SessionInventorySchema.parse(JSON.parse(String(row['inventory']))),
        delivered: row['delivered'] === 1,
      }));
    },

    /** Adds 1 to the sequence, before anything is sent. Without a counter, it starts an epoch. */
    save(hostId: string, adapterType: string, inventory: SessionInventory): void {
      attempt(() =>
        db
          .prepare(
            `INSERT INTO inventories VALUES (?, ?, ?, 1, ?, 0)
             ON CONFLICT DO UPDATE
               SET sequence = sequence + 1, inventory = excluded.inventory, delivered = 0`,
          )
          .run(hostId, adapterType, randomUUID(), JSON.stringify(inventory)),
      );
    },

    /** The server does not know the epoch: the same snapshot goes first in another one. */
    restartEpoch(hostId: string, adapterType: string): void {
      attempt(() =>
        db
          .prepare(
            `UPDATE inventories SET epoch = ?, sequence = 1, delivered = 0
              WHERE host_id = ? AND adapter_type = ?`,
          )
          .run(randomUUID(), hostId, adapterType),
      );
    },

    /** Does nothing if there is already a newer one. */
    markDelivered(hostId: string, adapterType: string, { epoch, sequence }: Snapshot): void {
      attempt(() =>
        db
          .prepare(
            `UPDATE inventories SET delivered = 1
              WHERE host_id = ? AND adapter_type = ? AND epoch = ? AND sequence = ?`,
          )
          .run(hostId, adapterType, epoch, sequence),
      );
    },

    command(commandId: string): JournalEntry | null {
      return attempt(() => {
        const row = db.prepare('SELECT * FROM commands WHERE command_id = ?').get(commandId);
        return row ? toEntry(row) : null;
      });
    },

    /** Writes the whole entry, as not reported to the server. */
    saveCommand(entry: JournalEntry): void {
      attempt(() =>
        db
          .prepare(
            `INSERT OR REPLACE INTO commands
               (command_id, host_id, lease_id, run_id, kind, adapter_type, repository_ref,
                stage, accepted, receipt, delivered, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          )
          .run(
            entry.commandId,
            entry.hostId,
            entry.leaseId,
            entry.runId,
            entry.kind,
            entry.adapterType,
            entry.repositoryRef,
            entry.stage,
            entry.accepted ? 1 : 0,
            entry.receipt && JSON.stringify(entry.receipt),
            Date.now(),
          ),
      );
    },

    /** The oldest first. */
    unreportedCommands(hostId: string): JournalEntry[] {
      return attempt(() =>
        db
          .prepare(
            'SELECT * FROM commands WHERE host_id = ? AND delivered = 0 ORDER BY updated_at, rowid',
          )
          .all(hostId)
          .map(toEntry),
      );
    },

    markReported(commandId: string): void {
      attempt(() =>
        db
          .prepare('UPDATE commands SET delivered = 1, updated_at = ? WHERE command_id = ?')
          .run(Date.now(), commandId),
      );
    },

    /** Repository of the launch, by this connector, of that session for that run. */
    launchedIn(
      hostId: string,
      launch: { runId: string; adapterType: string; externalSessionId: string },
    ): string | null {
      const row = attempt(() =>
        db
          .prepare(
            `SELECT repository_ref FROM commands
              WHERE host_id = ? AND kind = 'launch_agent' AND run_id = ? AND adapter_type = ?
                AND json_extract(receipt, '$.status') = 'succeeded'
                AND json_extract(receipt, '$.result.externalSessionId') = ?`,
          )
          .get(hostId, launch.runId, launch.adapterType, launch.externalSessionId),
      );
      return row ? textOrNull(row['repository_ref']) : null;
    },

    /** Forgets old orders, except the launches of sessions that are still listed. */
    purgeCommands(now = Date.now()): void {
      attempt(() =>
        db
          .prepare(
            `DELETE FROM commands
              WHERE delivered = 1 AND updated_at < ?
                AND NOT (kind = 'launch_agent' AND EXISTS (
                  SELECT 1 FROM inventories, json_each(inventories.inventory, '$.sessions') AS listed
                   WHERE inventories.host_id = commands.host_id
                     AND inventories.adapter_type = commands.adapter_type
                     AND json_extract(listed.value, '$.externalId')
                       = json_extract(commands.receipt, '$.result.externalSessionId')))`,
          )
          .run(now - KEPT_AFTER_DELIVERY_MS),
      );
    },

    clear(): void {
      attempt(() => db.exec('DELETE FROM inventories; DELETE FROM commands'));
    },

    close(): void {
      db.close();
    },
  };
}
