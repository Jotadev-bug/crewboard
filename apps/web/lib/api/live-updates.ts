import {
  type BoardSnapshot,
  type DomainEventType,
  type EventEnvelope,
  EventEnvelopeSchema,
  SSE_RESYNC_EVENT,
} from '@crewboard/protocol';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { CrewboardApi } from './client';
import { isSignedOut, retryDelay } from './errors';
import { queryKeys } from './query-keys';

/** A burst of events is one reload. */
const BATCH_MS = 100;
/** The browser reconnects in about 3 s: a shorter cut is not worth a notice. */
const GRACE_MS = 5_000;
/** Open for this long, the next cut is a new problem and not the same one. */
const STABLE_MS = 60_000;
/** EventSource.CLOSED, which does not exist outside a browser. */
const CLOSED = 2;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The event stream of one organization (docs/protocol/rest.md, event stream). An event only says
 * what to load again: nothing of it is shown. A stream only covers what is read after its cursor,
 * so it is opened with the one of the board or, without a board, everything is read once it opens.
 */
export class LiveUpdates {
  /** The stream has been down for a while: what is on screen may be old. */
  lost = false;
  #orgId = '';
  /** Aborted when the stream of this organization is no longer wanted. */
  #run = new AbortController();
  #source: EventSource | null = null;
  #failures = 0;
  #stable: ReturnType<typeof setTimeout> | undefined;
  #grace: ReturnType<typeof setTimeout> | undefined;
  #skipPause: (() => void) | null = null;
  /** Reloads under way. True if something else happened meanwhile. */
  readonly #reloading = new Map<string, boolean>();
  readonly #listeners = new Set<() => void>();

  constructor(
    private readonly api: CrewboardApi,
    private readonly queryClient: QueryClient,
  ) {}

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Does nothing if it is already following that organization: a stream outlives the page. */
  start(orgId: string, after?: string): void {
    if (this.#orgId === orgId) return;
    this.stop();
    this.#orgId = orgId;
    this.#run = new AbortController();
    // The role was read before the board, so its cursor does not cover it.
    if (after !== undefined) this.#reload(queryKeys.organizations);
    this.#open(after);
  }

  stop(): void {
    this.#run.abort();
    this.#orgId = '';
    this.#failures = 0;
    this.#source?.close();
    this.#source = null;
    clearTimeout(this.#stable);
    this.#skipPause?.();
    this.#setDown(false);
  }

  /** The person does not want to wait for the next attempt. */
  retry(): void {
    this.#skipPause?.();
  }

  #open(after?: string): void {
    const source = this.api.openEvents(this.#orgId, after);
    // The simulated data has no events.
    if (!source) return this.#setDown(false);
    this.#source = source;
    source.onopen = () => {
      this.#setDown(false);
      this.#stable = setTimeout(() => (this.#failures = 0), STABLE_MS);
      if (after === undefined) this.#reload(['org', this.#orgId], queryKeys.organizations);
    };
    source.onmessage = ({ data }: MessageEvent<string>) => this.#onEvent(data);
    source.addEventListener(SSE_RESYNC_EVENT, () => void this.#restart(false));
    source.onerror = () => {
      clearTimeout(this.#stable);
      this.#setDown(true);
      // Otherwise the browser is already reconnecting, with the last cursor it received.
      if (source.readyState === CLOSED) void this.#restart(true);
    };
  }

  #onEvent(data: string): void {
    let event: EventEnvelope | undefined;
    try {
      event = EventEnvelopeSchema.parse(JSON.parse(data));
    } catch {
      // Something changed and it is not known what.
      return this.#reload(['org', this.#orgId], queryKeys.organizations);
    }
    this.#reload(...keysOf(event));
  }

  /** From the beginning. When the browser gave up it does not say why, so first we `ask`. */
  async #restart(ask: boolean): Promise<void> {
    const { signal } = this.#run;
    clearTimeout(this.#stable);
    this.#source?.close();
    this.#source = null;
    this.#setDown(true);
    do {
      await this.#pause();
      if (signal.aborted) return;
      if (!ask) break;
      try {
        const me = await this.api.getMe(signal);
        const list = await this.api.listOrganizations(signal);
        if (signal.aborted) return;
        this.queryClient.setQueryData(queryKeys.me, me);
        this.queryClient.setQueryData(queryKeys.organizations, list);
        // The page sees it in the list and leaves.
        if (!list.organizations.some(({ id }) => id === this.#orgId)) return this.stop();
        ask = false;
      } catch (error) {
        if (signal.aborted) return;
        if (isSignedOut(error)) return this.#waitForSignIn();
      }
    } while (ask);

    const board = this.queryClient.getQueryCache().find<BoardSnapshot>({
      queryKey: ['org', this.#orgId, 'board'],
      exact: false,
      type: 'active',
    });
    if (board) {
      await this.queryClient.refetchQueries({ queryKey: board.queryKey, exact: true });
      if (signal.aborted) return;
      if (board.state.status === 'success' && board.state.data) {
        this.#reload(
          queryKeys.projects(this.#orgId),
          queryKeys.members(this.#orgId),
          queryKeys.invitations(this.#orgId),
          queryKeys.hosts(this.#orgId),
          queryKeys.sessions(this.#orgId),
          queryKeys.runs(this.#orgId),
          queryKeys.reviews(this.#orgId),
          queryKeys.grants(this.#orgId),
          queryKeys.organizations,
        );
        return this.#open(board.state.data.cursor);
      }
    }
    this.#open();
  }

  /**
   * The page keeps what it shows and what is being written, and says that the session ended. It asks
   * who is there on coming back to it, and that answer starts the stream again.
   */
  #waitForSignIn(): void {
    const { signal } = this.#run;
    const unsubscribe = this.queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (event.query.queryKey[0] !== queryKeys.me[0]) return;
      unsubscribe();
      if (!signal.aborted) void this.#restart(true);
    });
    signal.addEventListener('abort', unsubscribe);
    this.#reload(queryKeys.me, queryKeys.organizations, ['org', this.#orgId]);
  }

  /** None the first time; then 1 s and double up to 30 s. */
  async #pause(): Promise<void> {
    const failures = this.#failures++;
    if (failures === 0) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, retryDelay(failures - 1));
      this.#skipPause = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.#skipPause = null;
  }

  #reload(...keys: QueryKey[]): void {
    for (const key of keys) {
      const id = JSON.stringify(key);
      const running = this.#reloading.has(id);
      this.#reloading.set(id, true);
      if (!running) void this.#reloadUntilQuiet(id, key);
    }
  }

  /** One at a time: a read that is replaced on every event would never end. */
  async #reloadUntilQuiet(id: string, queryKey: QueryKey): Promise<void> {
    while (this.#reloading.get(id)) {
      await sleep(BATCH_MS);
      this.#reloading.set(id, false);
      // It also replaces a read that started before the event and may not include it.
      await this.queryClient.invalidateQueries({ queryKey });
    }
    this.#reloading.delete(id);
  }

  #setDown(down: boolean): void {
    if (!down) {
      clearTimeout(this.#grace);
      this.#grace = undefined;
      this.#setLost(false);
    } else {
      this.#grace ??= setTimeout(() => this.#setLost(true), GRACE_MS);
    }
  }

  #setLost(lost: boolean): void {
    if (this.lost === lost) return;
    this.lost = lost;
    this.#listeners.forEach((listener) => listener());
  }
}

/** What each event makes old. The types that no page shows yet, and the unknown ones, nothing. */
function keysOf({ type, orgId, resourceId, payload }: EventEnvelope): QueryKey[] {
  switch (type as DomainEventType) {
    case 'member.changed':
      return [
        queryKeys.members(orgId),
        queryKeys.invitations(orgId),
        // It may be the role of whoever is looking.
        queryKeys.organizations,
      ];
    case 'host.status.changed':
      return [queryKeys.hosts(orgId), queryKeys.sessions(orgId), queryKeys.runs(orgId)];
    case 'host.control.changed':
      return [queryKeys.hosts(orgId), queryKeys.grants(orgId)];
    case 'run.state.changed':
    case 'command.state.changed':
      return [queryKeys.runs(orgId)];
    case 'agent.session.updated':
    case 'task.session.changed':
      return [queryKeys.sessions(orgId)];
    case 'project.created':
      return [queryKeys.projects(orgId)];
    case 'project.updated':
      return [queryKeys.projects(orgId), queryKeys.board(orgId, resourceId)];
    case 'task.created':
    case 'task.updated':
      return [queryKeys.board(orgId, String(payload['projectId']))];
    case 'task.moved':
      // It may be the decision of a person.
      return [
        queryKeys.board(orgId, String(payload['projectId'])),
        queryKeys.taskReview(orgId, resourceId),
      ];
    case 'review.updated':
      return [queryKeys.taskReview(orgId, String(payload['taskId']))];
    default:
      return [];
  }
}
