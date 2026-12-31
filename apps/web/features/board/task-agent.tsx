'use client';

import type { AgentSession, Host, Member, Organization, Project } from '@crewboard/protocol';
import { Button, cx, Field, Notice, Select } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useApi } from '../../lib/api/context';
import { hasCode, isUncertain } from '../../lib/api/errors';
import {
  queryKeys,
  queryProblem,
  useConnectionLost,
  useHosts,
  useHostSessions,
  useMe,
} from '../../lib/api/queries';
import { canLinkSessions } from '../../lib/roles';
import { text } from '../../lib/text';
import { describeError } from '../shell/errors';
import { ChangeProblem, keepsData } from '../shell/page';
import { useBoardNotices } from './notices';
import { type BoardSessions, needsAttention, staleReason } from './sessions';

export const SimulatedTag = () => (
  <strong className="shrink-0 rounded-xs border border-signal/60 px-1 text-[0.75rem] font-semibold text-signal">
    {text.agent.simulated}
  </strong>
);

export interface TaskAgentProps {
  organization: Organization;
  taskId: string;
  project: Project;
  sessions: BoardSessions;
  members: readonly Member[] | undefined;
  now: number;
}

/**
 * The agent linked to a task, beside its form: linking is immediate and does not change the task.
 * The API decides who can; this only avoids offering what it would refuse.
 */
export function TaskAgent(props: TaskAgentProps) {
  const { organization, project, taskId, sessions, members, now } = props;
  const { id: orgId, role } = organization;
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState<'picker' | 'unlink' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  /** When an answer was lost: nobody knows until the sessions are read again. */
  const [failedAt, setFailedAt] = useState(0);
  const { report } = useBoardNotices();

  const reload = () => queryClient.invalidateQueries({ queryKey: queryKeys.sessions(orgId) });
  const options = {
    onMutate: () => setDone(null),
    onError: (error: Error) => {
      setFailedAt(Date.now());
      void reload();
      // The panel was closed meanwhile: there is nowhere else to say it.
      if (heading.current) return;
      const lost = isUncertain(error);
      report({
        project,
        title: lost ? text.agent.awayUncertain : text.agent.awayFailed,
        detail: lost ? text.agent.awayCheck : describeError(error),
        needsReload: false,
        loadedAt: sessions.loadedAt,
      });
    },
  };
  /** Pending until it is seen in the list. The button that was used is gone, and the focus with it. */
  const finish = async (message: string) => {
    await reload();
    setOpen(null);
    setDone(message);
    heading.current?.focus();
  };
  const link = useMutation({
    ...options,
    mutationFn: (sessionId: string) => api.linkSession(orgId, taskId, sessionId),
    onSuccess: () => finish(text.agent.linked),
  });
  const unlink = useMutation({
    ...options,
    mutationFn: (sessionId: string) => api.unlinkSession(orgId, taskId, sessionId),
    onSuccess: () => finish(text.agent.unlinked),
  });

  const session = sessions.byTask?.get(taskId);
  const checked = sessions.loadedAt > failedAt;
  const writes = canLinkSessions(role);

  let content: ReactNode;
  if (!sessions.byTask) {
    content = (
      <p role="status" className="text-muted">
        {sessions.failed ? text.agent.unknown : text.site.loading}
      </p>
    );
  } else if (session) {
    const own = session.host.ownerUserId === me.data?.id;
    const owner = members?.find(({ userId }) => userId === session.host.ownerUserId)?.displayName;
    content = (
      <>
        {/* A lost answer needs no explanation once the agent is here. */}
        {hasCode(link.error, 'already_linked') && link.variables !== session.id ? (
          <Notice tone="error" role="alert">
            <p>{text.agent.taskTaken}</p>
          </Notice>
        ) : null}
        <LinkedAgent session={session} owner={owner} lost={sessions.lost} now={now} />
        {!writes ? (
          <p className="text-muted">{text.agent.viewer}</p>
        ) : open === 'unlink' ? (
          <Notice
            tone="warning"
            role="alert"
            title={text.agent.unlinkConfirm}
            actions={
              <>
                <Button autoFocus disabled={unlink.isPending} onClick={() => setOpen(null)}>
                  {text.form.cancel}
                </Button>
                <Button disabled={unlink.isPending} onClick={() => unlink.mutate(session.id)}>
                  {unlink.isPending ? text.agent.unlinking : text.agent.unlink}
                </Button>
              </>
            }
          >
            <p>{own ? text.agent.unlinkBodyOwn : text.agent.unlinkBody(owner)}</p>
          </Notice>
        ) : (
          <Button
            className="justify-self-start"
            onClick={() => {
              link.reset();
              setOpen('unlink');
            }}
          >
            {text.agent.unlink}
          </Button>
        )}
        {unlink.isPending || unlink.variables !== session.id ? null : (
          <ChangeProblem error={unlink.error} uncertain={text.agent.unlinkUncertain} />
        )}
      </>
    );
  } else {
    content = (
      <>
        <p>{text.agent.none}</p>
        {!writes || project.archivedAt !== null ? (
          <p className="text-muted">{writes ? text.agent.archived : text.agent.viewer}</p>
        ) : open === 'picker' ? (
          <Picker
            orgId={orgId}
            userId={me.data?.id}
            now={now}
            busy={link.isPending}
            onCancel={() => {
              link.reset();
              setOpen(null);
            }}
            onLink={link.mutate}
            problem={(list) => {
              if (link.isPending) return null;
              const taken = list?.find(({ id }) => id === link.variables)?.task;
              return (
                <ChangeProblem
                  error={link.error}
                  says={{
                    not_found: text.agent.linkGone,
                    forbidden: text.agent.linkForbidden,
                    ...(taken ? { already_linked: text.agent.sessionTaken(taken.title) } : {}),
                  }}
                  uncertain={checked ? text.agent.linkUncertainMissing : text.agent.linkUncertain}
                />
              );
            }}
          />
        ) : (
          <Button className="justify-self-start" onClick={() => setOpen('picker')}>
            {text.agent.link}
          </Button>
        )}
      </>
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-2 border-t border-line pt-4 text-sm [overflow-wrap:anywhere]"
    >
      <h3 id={titleId} ref={heading} tabIndex={-1} className="font-semibold">
        {text.agent.title}
      </h3>
      <p role="status" className="sr-only">
        {done}
      </p>
      {content}
    </section>
  );
}

function LinkedAgent({
  session,
  owner,
  lost,
  now,
}: {
  session: AgentSession;
  owner: string | undefined;
  lost: boolean;
  now: number;
}) {
  const { host, adapter, agentType, kind, state, observedAt, repositoryRef, branch } = session;
  const reason = staleReason(session, lost);
  const kindName = text.agent.kind(kind);
  return (
    <div className="grid gap-2">
      <div>
        <p className="flex flex-wrap items-baseline gap-x-1.5">
          {reason ? <span>{text.agent.lastKnown}</span> : null}
          <strong className={cx('font-semibold', needsAttention(session) && 'text-alarm')}>
            {text.agent.state(session)}
          </strong>
          {adapter.simulated ? <SimulatedTag /> : null}
        </p>
        <p className="text-muted">
          {reason ? text.agent.notNow(observedAt, now, reason) : text.agent.seen(observedAt, now)}{' '}
          {state === 'done' ? text.agent.review : null}
        </p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <Fact label={text.agent.title}>
          {text.agent.name(agentType)}
          {kindName ? ` (${kindName})` : null}
        </Fact>
        <Fact label={text.agent.host}>
          {host.label}, {text.agent.hostStatus(host.status)}.{' '}
          {owner ? `${text.hosts.owner(owner)} ` : null}
          {host.lastSeenAt === null
            ? text.hosts.neverSeen
            : text.hosts.lastSeen(host.lastSeenAt, now, host.status === 'online')}
        </Fact>
        {repositoryRef ? <Fact label={text.agent.repository}>{repositoryRef}</Fact> : null}
        {branch ? <Fact label={text.agent.branch}>{branch}</Fact> : null}
      </dl>
    </div>
  );
}

export const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt className="text-muted">{label}</dt>
    <dd className="min-w-0">{children}</dd>
  </>
);

/** An error is not an empty list, and what was read before still helps to choose. */
export const ListProblem = ({ problem }: { problem: Error | null }) =>
  problem ? (
    <Notice tone="warning">
      <p>
        {text.agent.listFailed} {describeError(problem)}
      </p>
    </Notice>
  ) : null;

export const Loading = () => (
  <p role="status" className="text-muted">
    {text.site.loading}
  </p>
);

interface PickerProps {
  orgId: string;
  userId: string | undefined;
  now: number;
  busy: boolean;
  onCancel: () => void;
  onLink: (sessionId: string) => void;
  /** What went wrong with the last attempt, given the sessions of the host. */
  problem: (sessions: readonly AgentSession[] | undefined) => ReactNode;
}

function Picker(props: PickerProps) {
  const { orgId, userId, onCancel } = props;
  const hosts = useHosts(orgId);
  const [chosen, setChosen] = useState<string | null>(null);
  const failure = queryProblem(hosts);
  const all = failure && !keepsData(failure) ? undefined : hosts.data;
  const own = userId ? all?.filter(({ ownerUserId }) => ownerUserId === userId) : undefined;
  const host =
    own?.find(({ id }) => id === chosen) ??
    own?.find(({ status }) => status === 'online') ??
    own?.[0];
  const cancel = <Button onClick={onCancel}>{text.form.cancel}</Button>;
  return (
    <div
      className="grid gap-3 rounded-sm border border-line bg-ground p-3"
      onKeyDown={(event) => {
        // It would send the form of the task.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
        }
      }}
    >
      <p className="text-muted">{text.agent.saysNothing}</p>
      <ListProblem problem={failure} />
      {!own ? (
        failure ? null : (
          <Loading />
        )
      ) : !host ? (
        <p>{text.agent.noHosts}</p>
      ) : (
        <>
          <Field label={text.agent.host} hint={text.agent.hostHint}>
            {(control) => (
              <Select
                {...control}
                autoFocus
                value={host.id}
                disabled={props.busy}
                onChange={(event) => setChosen(event.target.value)}
              >
                {own.map(({ id, label, status }) => (
                  <option key={id} value={id}>
                    {text.agent.hostOption(label, status)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <HostAgents key={host.id} {...props} host={host} cancel={cancel} />
        </>
      )}
      {host ? null : <div className="flex justify-end">{cancel}</div>}
    </div>
  );
}

interface HostAgentsProps extends Pick<
  PickerProps,
  'orgId' | 'now' | 'busy' | 'onLink' | 'problem'
> {
  host: Host;
  cancel: ReactNode;
  /** The one of a run: only agents of its adapter, and the one its task already has can be it. */
  run?: { taskId: string; adapterType: string };
  submit?: string;
  submitting?: string;
}

/** The agents that one host lists, to choose one. */
export function HostAgents({
  orgId,
  host,
  now,
  busy,
  onLink,
  problem,
  cancel,
  run,
  submit = text.agent.linkSubmit,
  submitting = text.agent.linking,
}: HostAgentsProps) {
  const query = useHostSessions(orgId, host.id);
  const lost = useConnectionLost(query);
  const [selected, setSelected] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const group = useId();
  const failure = queryProblem(query);
  const data = failure && !keepsData(failure) ? undefined : query.data;
  // The API refuses the ones that its host no longer lists.
  const listed = data?.sessions.filter(
    (session) => session.listed && (!run || session.adapter.type === run.adapterType),
  );
  const isFree = ({ task }: AgentSession) => task === null || task.id === run?.taskId;
  // First the ones that can be chosen.
  const list = listed && [
    ...listed.filter(isFree),
    ...listed.filter((session) => !isFree(session)),
  ];
  const target = list?.find((session) => session.id === selected && isFree(session));
  const unreadable = host.adapters.filter(
    ({ availability }) => !availability.available || !availability.capabilities.listSessions,
  );
  return (
    <>
      <ListProblem problem={failure} />
      {host.lastSeenAt === null ? (
        <p>{text.agent.neverSeen}</p>
      ) : host.status !== 'online' ? (
        <p>{text.agent.offlineList}</p>
      ) : null}
      {unreadable.map((adapter) => (
        <p key={adapter.adapterType}>
          {text.hosts.adapter(adapter)} {text.agent.incomplete}
        </p>
      ))}
      {!list ? (
        failure ? null : (
          <Loading />
        )
      ) : list.length === 0 ? (
        host.lastSeenAt === null ? null : (
          <p>{text.agent.noSessions}</p>
        )
      ) : (
        <fieldset disabled={busy} className="min-w-0">
          <legend className="mb-1 font-semibold">{text.agent.choose}</legend>
          <div className="max-h-72 divide-y divide-line overflow-y-auto rounded-sm border border-line bg-ground">
            {list.map((session) => (
              <Choice
                key={session.id}
                group={group}
                session={session}
                free={isFree(session)}
                lost={lost}
                now={now}
                checked={session.id === target?.id}
                onChoose={() => setSelected(session.id)}
              />
            ))}
          </div>
        </fieldset>
      )}
      {data?.truncated ? <p>{text.agent.truncated}</p> : null}
      {missing && !target ? (
        <p role="alert" className="text-alarm">
          {text.agent.chooseFirst}
        </p>
      ) : (
        problem(list)
      )}
      <div className="flex justify-end gap-2">
        {cancel}
        {list?.length ? (
          <Button
            disabled={busy}
            onClick={() => {
              setMissing(!target);
              if (target) onLink(target.id);
            }}
          >
            {busy ? submitting : submit}
          </Button>
        ) : null}
      </div>
    </>
  );
}

function Choice({
  group,
  session,
  free,
  lost,
  now,
  checked,
  onChoose,
}: {
  group: string;
  session: AgentSession;
  free: boolean;
  lost: boolean;
  now: number;
  checked: boolean;
  onChoose: () => void;
}) {
  const { adapter, agentType, observedAt, repositoryRef, branch, task } = session;
  const reason = staleReason(session, lost);
  return (
    <label
      className={cx(
        'flex items-start gap-2 px-2 py-1.5',
        !free ? 'cursor-not-allowed text-muted' : 'cursor-pointer hover:bg-ground',
      )}
    >
      <input
        type="radio"
        name={group}
        checked={checked}
        disabled={!free}
        onChange={onChoose}
        className="mt-[3px] shrink-0 accent-accent"
      />
      <span className="grid min-w-0">
        <span className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="font-semibold">{text.agent.name(agentType)}</span>
          {adapter.simulated ? <SimulatedTag /> : null}
        </span>
        <span>
          {reason ? `${text.agent.lastKnown} ` : null}
          {text.agent.state(session)},{' '}
          {(reason ? text.agent.lastKnownAgo : text.card.ago)(observedAt, now)}
        </span>
        <span className="text-muted">
          {[repositoryRef, branch].filter((value) => value !== undefined).join(', ')}
        </span>
        {task ? <span>{text.agent.takenBy(task.title)}</span> : null}
      </span>
    </label>
  );
}
