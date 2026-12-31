import { DomainEventSchema, SSE_RESYNC_EVENT } from '@crewboard/protocol';
import type { FastifyBaseLogger } from 'fastify';
import type { OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { connect, type Db } from '../../database.js';
import { ApiError } from '../../errors.js';
import type { Listener } from './listener.js';
import { createEventLog, type StoredEvent, type Subscriber } from './log.js';

/** ADR-002, point 9, and ADR-004. With these, a stream outlives its permission by 4.5 s at most. */
const TIMINGS = {
  /** How often every permission is checked. Also finds the events whose notice was lost. */
  checkMs: 1_500,
  checkRetryMs: 250,
  /** Of each query, counting the wait for a connection. */
  queryMs: 1_000,
  watchMs: 500,
  /** Without a good check for this long, the stream is cut. */
  staleMs: 4_000,
  heartbeatMs: 15_000,
};
export type StreamTimings = typeof TIMINGS;

const EVENTS_PER_READ = 500;
/** Not those of the rest of the API: neither can leave the other without connections. */
const CONNECTIONS = 3;

interface Stream extends Subscriber {
  response: ServerResponse;
  /** Cursor of the last thing that was written. */
  position: bigint;
  /** When the last query that confirmed the permission started. */
  checkedAt: number;
  /** The client is not reading as fast as we write. Nothing more is written until it does. */
  blocked: boolean;
  /** It was already blocked at the previous heartbeat. */
  stuck: boolean;
}

/** `null` is a cursor that cannot be understood; `undefined`, none. */
export type From = bigint | null | undefined;

/** Does not go back when the clock of the machine is corrected. */
const now = () => performance.now();

const RESYNC = `event: ${SSE_RESYNC_EVENT}\ndata: {}\n\n`;

export type EventStreams = ReturnType<typeof createEventStreams>;

/** The open streams of this process. They share the queries: there is none per client. */
export function createEventStreams(
  /** Of the rest of the API. Only for opening, when the guards have just used it. */
  db: Db,
  databaseUrl: string,
  /** Shared with the rest of the API. Whoever created it closes it. */
  listener: Listener,
  log: FastifyBaseLogger,
  overrides: Partial<StreamTimings> = {},
) {
  const timings = { ...TIMINGS, ...overrides };
  const database = connect(
    databaseUrl,
    (err) => log.warn({ err }, 'idle connection of the event stream lost'),
    {
      statementMs: timings.queryMs,
      queryMs: timings.queryMs + 500,
      connectionMs: timings.queryMs,
      max: CONNECTIONS,
    },
  );
  const eventLog = createEventLog(database.db);
  const { stateFor } = createEventLog(db);
  const unsubscribe = listener.subscribe((orgId) => {
    if (orgId !== undefined) void deliver(orgId);
  });

  const streams = new Set<Stream>();
  /** Organizations being read. True if something else has happened meanwhile. */
  const reading = new Map<string, boolean>();
  let timers: NodeJS.Timeout[] | undefined;
  let nextCheck: NodeJS.Timeout | undefined;
  let checksFail = false;
  let closed = false;

  /** The abandoned query ends by itself soon after, with the timeouts of its connection. */
  async function inTime<T>(query: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ApiError('unavailable')), timings.queryMs);
    });
    try {
      return await Promise.race([query, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  function write(stream: Stream, text: string): void {
    if (!stream.response.write(text)) stream.blocked = true;
  }

  /** Destroys the connection: whatever the client has not received yet must not reach it. */
  function cut(stream: Stream): void {
    streams.delete(stream);
    stream.response.destroy();
  }

  function resync(stream: Stream): void {
    streams.delete(stream);
    stream.response.end(RESYNC);
  }

  function send(stream: Stream, stored: readonly StoredEvent[]): void {
    let text = '';
    for (const { cursor, event } of stored) {
      const parsed = DomainEventSchema.safeParse(event);
      if (!parsed.success) {
        // Skipping it would hide a change. The next snapshot already includes it.
        log.error({ event: 'events.invalid', orgId: stream.orgId, cursor: String(cursor) });
        resync(stream);
        return;
      }
      text += `id: ${cursor}\ndata: ${JSON.stringify(parsed.data)}\n\n`;
      stream.position = cursor;
    }
    if (text !== '') write(stream, text);
  }

  /** One query for all those who are at the same point, which is nearly always everybody. */
  async function readOnce(orgId: string): Promise<void> {
    const byPosition = new Map<bigint, Stream[]>();
    for (const stream of streams) {
      if (stream.orgId !== orgId || stream.blocked) continue;
      const group = byPosition.get(stream.position);
      if (group) group.push(stream);
      else byPosition.set(stream.position, [stream]);
    }
    // First those who are up to date, so that nobody waits for someone else's replay.
    const groups = [...byPosition].sort(([a], [b]) => (a < b ? 1 : -1));
    for (const [position, group] of groups) {
      const startedAt = now();
      const batch = await inTime(eventLog.read(orgId, position, EVENTS_PER_READ, group));
      group.forEach((stream, n) => {
        if (!streams.has(stream)) return;
        if (!batch.allowed.has(n)) return cut(stream);
        stream.checkedAt = Math.max(stream.checkedAt, startedAt);
        // Purged, or ahead of the log after restoring a backup.
        if (position < batch.first || position > batch.last) return resync(stream);
        send(stream, batch.events);
      });
      if (batch.events.length === EVENTS_PER_READ) reading.set(orgId, true);
    }
  }

  /** One at a time per organization: a burst of notices becomes a single read. */
  async function deliver(orgId: string): Promise<void> {
    if (reading.has(orgId)) {
      reading.set(orgId, true);
      return;
    }
    try {
      do {
        reading.set(orgId, false);
        await readOnce(orgId);
      } while (reading.get(orgId) && !closed);
    } catch (err) {
      // The next check sees that they are behind and tries again.
      if (!closed) log.warn({ event: 'events.read_failed', orgId, err }, 'events not read');
    } finally {
      reading.delete(orgId);
    }
  }

  async function checkAll(): Promise<void> {
    const asked = [...streams];
    if (asked.length === 0) return;
    const startedAt = now();
    const allowed = await inTime(eventLog.check(asked));
    const behind = new Set<string>();
    asked.forEach((stream, n) => {
      if (!streams.has(stream)) return;
      const last = allowed.get(n);
      if (last === undefined) return cut(stream);
      stream.checkedAt = Math.max(stream.checkedAt, startedAt);
      if (last !== stream.position) behind.add(stream.orgId);
    });
    for (const orgId of behind) void deliver(orgId);
  }

  async function checkLoop(): Promise<void> {
    const startedAt = now();
    let wait = timings.checkMs;
    if (streams.size > 0) listener.ensure();
    try {
      await checkAll();
      checksFail = false;
    } catch (err) {
      wait = 0;
      if (!checksFail && !closed) log.warn({ event: 'events.check_failed', err }, 'not checked');
      checksFail = true;
    }
    if (closed) return;
    const delay = wait === 0 ? timings.checkRetryMs : Math.max(0, wait - (now() - startedAt));
    nextCheck = setTimeout(() => void checkLoop(), delay).unref();
  }

  /** Does not wait for any query, so it also works when none of them ends. */
  function cutUnchecked(): void {
    const oldest = now() - timings.staleMs;
    for (const stream of streams) if (stream.checkedAt < oldest) cut(stream);
  }

  /** Says up to where the client is, even when nothing happens. */
  function heartbeat(): void {
    for (const stream of streams) {
      if (!stream.blocked) write(stream, `id: ${stream.position}\n\n`);
      else if (stream.stuck) cut(stream);
      else stream.stuck = true;
    }
  }

  function start(): void {
    if (timers) return;
    timers = [
      setInterval(cutUnchecked, timings.watchMs).unref(),
      setInterval(heartbeat, timings.heartbeatMs).unref(),
    ];
    listener.ensure();
    void checkLoop();
  }

  return {
    /**
     * Fails without having answered anything, or answers and ends when the stream does. `onOpen`
     * runs in between, when it is certain that it will be answered.
     */
    async serve(
      subscriber: Subscriber,
      from: From,
      response: ServerResponse,
      onOpen: () => OutgoingHttpHeaders,
    ): Promise<void> {
      const checkedAt = now();
      const state = await stateFor(subscriber);
      if (!state.hasSession) throw new ApiError('unauthenticated');
      if (!state.isMember) throw new ApiError('not_found');
      if (closed) throw new ApiError('unavailable');

      const ended = new Promise<void>((resolve) => response.once('close', resolve));
      const headers = onOpen();
      if (response.destroyed) return;
      response.writeHead(200, {
        ...headers,
        'content-type': 'text/event-stream; charset=utf-8',
        // `no-transform`: a proxy that compresses would keep the events until it has enough.
        'cache-control': 'no-store, no-transform',
        'x-accel-buffering': 'no',
        // Nothing else will be asked through it. Otherwise it would hold up the closing of the API.
        connection: 'close',
      });
      const position = from === undefined ? state.last : from;
      if (position === null || position < state.first || position > state.last) {
        response.end(RESYNC);
        return ended;
      }

      const stream: Stream = {
        ...subscriber,
        response,
        position,
        checkedAt,
        blocked: false,
        stuck: false,
      };
      response.on('close', () => streams.delete(stream));
      response.on('drain', () => {
        stream.blocked = false;
        stream.stuck = false;
        if (streams.has(stream)) void deliver(stream.orgId);
      });
      // Also without anything to replay: the client keeps where it started.
      write(stream, `id: ${position}\n\n`);
      streams.add(stream);
      start();
      // Something may have happened since the cursor was read.
      void deliver(stream.orgId);
      return ended;
    },

    /** Ends every stream. The browsers open another one with the cursor they have. */
    async close(): Promise<void> {
      closed = true;
      unsubscribe();
      timers?.forEach(clearInterval);
      clearTimeout(nextCheck);
      for (const stream of streams) stream.response.end();
      streams.clear();
      await database.close();
    },
  };
}
