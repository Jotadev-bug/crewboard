import {
  CAPABILITY_OF,
  type CloseRunRequest,
  type Host,
  type HostRepositoryControl,
  type Run,
  type RunCommand,
  type RunDetail,
} from '@crewboard/protocol';

// What can be done with a run, from what the API says of it (rest.md, runs). The API decides: this
// only avoids offering what it would refuse, and says why.

export const launchOf = <T extends Pick<RunCommand, 'kind'>>({
  commands,
}: {
  commands: readonly T[];
}): T | undefined => commands.find(({ kind }) => kind === 'launch_agent');

type RunFacts = Pick<RunDetail, 'state' | 'commands'>;

/** The table of `close`. Empty: it ended, or its result is about to arrive. */
export function closeOutcomes(run: RunFacts): readonly CloseRunRequest['outcome'][] {
  switch (run.state) {
    case 'QUEUED':
    case 'DISPATCHED':
      return ['CANCELLED'];
    case 'STARTING':
    case 'RUNNING':
    case 'WAITING_INPUT':
    case 'UNKNOWN': {
      const launch = launchOf(run)?.state;
      return launch === 'succeeded' || launch === 'unknown'
        ? ['SUCCEEDED', 'FAILED', 'CANCELLED']
        : [];
    }
    default:
      return [];
  }
}

/** Nobody knows what became of it, or which session is its own: only a person or evidence can say. */
export const needsReconciliation = (run: RunFacts & Pick<Run, 'sessionId'>): boolean =>
  run.state === 'UNKNOWN' ||
  (run.state === 'STARTING' && run.sessionId === null && launchOf(run)?.state === 'succeeded');

export const canStateSession = (run: RunFacts & Pick<Run, 'sessionId'>): boolean => {
  const launch = launchOf(run)?.state;
  return (
    (run.state === 'STARTING' || run.state === 'UNKNOWN') &&
    run.sessionId === null &&
    (launch === 'succeeded' || launch === 'unknown')
  );
};

/** It comes from the machine, so without news of it, it is only the last known one. */
export const isRunStateOld = ({ state, host }: Pick<Run, 'state' | 'host'>): boolean =>
  host.status !== 'online' && ['STARTING', 'RUNNING', 'WAITING_INPUT'].includes(state);

export type LaunchObstacle = 'offline' | 'monitor' | 'policy' | 'not_granted' | 'adapter';

const launches = ({ allowed }: HostRepositoryControl) => allowed.includes('launch_agent');

export const launchRepositories = ({ control }: Host): HostRepositoryControl[] =>
  (control ?? []).filter((entry) => launches(entry) && entry.allowedToMe.includes('launch_agent'));

export const launchAdapters = ({ adapters }: Host) =>
  adapters.filter(
    ({ availability }) =>
      availability.available && availability.capabilities[CAPABILITY_OF.launch_agent],
  );

/** The first thing that prevents launching an agent there, or null. */
export function launchObstacle(host: Host): LaunchObstacle | null {
  if (host.status !== 'online') return 'offline';
  if (host.mode !== 'control') return 'monitor';
  if (!host.control?.some(launches)) return 'policy';
  if (launchRepositories(host).length === 0) return 'not_granted';
  if (launchAdapters(host).length === 0) return 'adapter';
  return null;
}
