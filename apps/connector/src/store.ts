import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SessionInventorySchema, type SessionInventory } from '@crewboard/protocol';
import { ConnectorError, systemCode } from './errors.js';

const SCHEMA_VERSION = 1;

/** Only the last snapshot of each adapter: a newer one makes the others useless (ADR-009). */
const SCHEMA = `
  CREATE TABLE inventories (
    host_id TEXT NOT NULL,
    adapter_type TEXT NOT NULL,
    epoch TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    inventory TEXT NOT NULL,
    delivered INTEGER NOT NULL CHECK (delivered IN (0, 1)),
    PRIMARY KEY (host_id, adapter_type)
  ) STRICT;
  PRAGMA user_version = ${SCHEMA_VERSION};
`;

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
      if (version === 0) opened.exec(SCHEMA);
      else if (version !== SCHEMA_VERSION) {
        throw new ConnectorError(`${file} was created by a newer version of Crewboard.`);
      }
      opened.exec('COMMIT');
      return opened;
    } catch (error) {
      opened.close();
      throw error;
    }
  });

  return {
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

    clear(): void {
      attempt(() => db.exec('DELETE FROM inventories'));
    },

    close(): void {
      db.close();
    },
  };
}
