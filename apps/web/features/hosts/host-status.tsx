import type { Host } from '@crewboard/protocol';
import { cx } from '@crewboard/ui';
import { text } from '../../lib/text';

/** Of the computer, not of its agents: without connection they may still be working. */
export function HostStatusLine({
  host: { status, lastSeenAt },
  now,
  lost = false,
  short = false,
}: {
  host: Host;
  now: number;
  /** The page could not be refreshed: it is what was last known. */
  lost?: boolean;
  short?: boolean;
}) {
  const online = status === 'online';
  return (
    <p className="text-sm">
      <span
        aria-hidden="true"
        className={cx(
          'mr-1.5 inline-block size-2.5 rounded-full border',
          online && !lost ? 'border-accent bg-accent' : 'border-edge',
        )}
      />
      {lost ? <span className="text-muted">{text.agent.lastKnown} </span> : null}
      <span className="font-semibold">{online ? text.hosts.online : text.hosts.offline}</span>
      <span className="text-muted">
        {' · '}
        {lastSeenAt === null
          ? text.hosts.neverSeen
          : short
            ? text.hosts.seen(lastSeenAt, now, online && !lost)
            : text.hosts.lastSeen(lastSeenAt, now, online)}
      </span>
    </p>
  );
}
