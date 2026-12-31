'use client';

import {
  type Host,
  isTerminalRunState,
  type Member,
  type Organization,
  type Project,
  PROTOCOL_VERSION,
  type Run,
  type Task,
} from '@crewboard/protocol';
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
  useMe,
  useRun,
  useTask,
  useTaskRuns,
} from '../../lib/api/queries';
import { canAttachRuns, canCloseRuns } from '../../lib/roles';
import {
  canStateSession,
  closeOutcomes,
  isBeingFound,
  isRunStateOld,
  launchAdapters,
  launchObstacle,
  launchOf,
  launchRepositories,
  needsReconciliation,
  orderObstacle,
  takesOrders,
} from '../../lib/runs';
import { text } from '../../lib/text';
import { useBoardNotices } from '../board/notices';
import { Fact, HostAgents, ListProblem, Loading, SimulatedTag } from '../board/task-agent';
import { describeError } from '../shell/errors';
import { ChangeProblem, keepsData } from '../shell/page';
import { OrderList, OrderObstacles, SendMessage, StopAgent } from './run-orders';

export interface TaskRunsProps {
  organization: Organization;
  taskId: string;
  project: Project;
  members: readonly Member[] | undefined;
  now: number;
}

/** What the changes of a run share: say how they went, also if the panel was closed meanwhile. */
export interface Changes {
  onMutate: () => void;
  onError: (error: Error) => void;
  /** Pending until it is seen in the list. The button that was used is gone, and the focus with it. */
  finish: (message: string) => Promise<void>;
}

/**
 * The runs of a task, beside its form. A run is an attempt that someone asked for: its state is not
 * the one of the task, the agent or the host. Nothing here asks for one again on its own.
 */
export function TaskRuns(props: TaskRunsProps) {
  const { organization, project, taskId, now } = props;
  const { id: orgId, role } = organization;
  const queryClient = useQueryClient();
  const query = useTaskRuns(orgId, taskId);
  const lost = useConnectionLost(query);
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [done, setDone] = useState<string | null>(null);
  const { report } = useBoardNotices();
  const problem = queryProblem(query);
  const list = problem && !keepsData(problem) ? undefined : query.data;

  const reload = () => queryClient.invalidateQueries({ queryKey: queryKeys.runs(orgId) });
  const changes: Changes = {
    onMutate: () => setDone(null),
    onError: (error) => {
      void reload();
      if (heading.current) return;
      const uncertain = isUncertain(error);
      report({
        project,
        title: uncertain ? text.run.awayUncertain : text.run.awayFailed,
        detail: uncertain ? text.agent.awayCheck : describeError(error),
        needsReload: false,
        loadedAt: query.dataUpdatedAt,
      });
    },
    finish: async (message) => {
      await Promise.all([
        reload(),
        queryClient.invalidateQueries({ queryKey: queryKeys.sessions(orgId) }),
      ]);
      setDone(message);
      heading.current?.focus();
    },
  };

  // Newest first, and there is no new one while another has not ended.
  const [latest, ...past] = list ?? [];
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-2 border-t border-line pt-4 text-sm [overflow-wrap:anywhere]"
      onKeyDown={(event) => {
        // It would send the form of the task.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
        }
      }}
    >
      <h3 id={titleId} ref={heading} tabIndex={-1} className="font-semibold">
        {text.run.title}
      </h3>
      <p role="status" className="sr-only">
        {done}
      </p>
      {problem ? (
        <Notice tone="warning">
          <p>
            {text.run.listFailed} {describeError(problem)}
          </p>
        </Notice>
      ) : null}
      {!list ? (
        problem ? null : (
          <Loading />
        )
      ) : (
        <>
          {latest ? (
            <LatestRun key={latest.id} {...props} run={latest} lost={lost} changes={changes} />
          ) : (
            <p>{text.run.none}</p>
          )}
          {latest && !isTerminalRunState(latest.state) ? null : role === 'viewer' ? (
            <p className="text-muted">{text.run.viewer}</p>
          ) : project.archivedAt !== null ? (
            <p className="text-muted">{text.run.archived}</p>
          ) : (
            <Launch {...props} changes={changes} />
          )}
          {past.length > 0 ? (
            <details>
              <summary className="w-fit cursor-pointer text-petrol">
                {text.run.past(past.length)}
              </summary>
              <ul className="mt-1 grid gap-0.5 text-muted">
                {past.map(({ id, attempt, state, host, createdAt }) => (
                  <li key={id}>{text.run.pastItem(attempt, state, host.label, createdAt, now)}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </section>
  );
}

function LatestRun({
  organization,
  members,
  now,
  run: listed,
  lost,
  changes,
}: TaskRunsProps & { run: Run; lost: boolean; changes: Changes }) {
  const { id: orgId, role } = organization;
  const api = useApi();
  const me = useMe().data?.id;
  const query = useRun(orgId, listed.id);
  const hosts = useHosts(orgId);
  const [open, setOpen] = useState<'attach' | 'close' | 'message' | 'stop' | null>(null);
  const problem = queryProblem(query);
  const detail = problem && !keepsData(problem) ? undefined : query.data;
  const run: Run = detail ?? listed;
  const { state, host, adapter, agentType, repositoryRef, requestedBy, attempt } = run;
  const ended = isTerminalRunState(state);

  const attach = useMutation({
    onMutate: changes.onMutate,
    onError: changes.onError,
    mutationFn: (sessionId: string) =>
      api.attachRunSession(orgId, run.id, { schemaVersion: PROTOCOL_VERSION, sessionId }),
    onSuccess: () => changes.finish(text.run.attached),
  });
  const close = useMutation({
    onMutate: changes.onMutate,
    onError: changes.onError,
    mutationFn: (outcome: ReturnType<typeof closeOutcomes>[number]) =>
      api.closeRun(orgId, run.id, { schemaVersion: PROTOCOL_VERSION, outcome }),
    onSuccess: () => changes.finish(text.run.closed),
  });
  const show = (panel: typeof open) => {
    attach.reset();
    close.reset();
    setOpen(panel);
  };

  const own = host.ownerUserId === me;
  const owner = members?.find(({ userId }) => userId === host.ownerUserId)?.displayName;
  const outcomes = detail ? closeOutcomes(detail) : [];
  const attachable = detail !== undefined && canStateSession(detail);
  const attaches = attachable && canAttachRuns(role, own);
  const closes = outcomes.length > 0 && canCloseRuns(role, own || requestedBy.userId === me);
  const unresolved = detail ? needsReconciliation(detail) : state === 'UNKNOWN';
  const finding = detail !== undefined && isBeingFound(detail, now);
  const launch = detail && launchOf(detail);
  // Who only reads is told below, once.
  const orders = detail && hosts.data && role !== 'viewer' && takesOrders(detail) ? detail : null;
  const target = hosts.data?.find(({ id }) => id === host.id);
  const messages = orders !== null && orderObstacle('send_message', orders, target) === null;
  const stops = orders !== null && orderObstacle('cancel_agent', orders, target) === null;
  const old = !ended && (lost || isRunStateOld(run));
  const withdraws = outcomes.length === 1;

  return (
    <>
      <div>
        <p className="flex flex-wrap items-baseline gap-x-1.5">
          {old ? <span>{text.agent.lastKnown}</span> : null}
          <strong
            className={cx(
              'font-semibold',
              ((unresolved && !finding) || state === 'WAITING_INPUT' || state === 'FAILED') &&
                'text-alarm',
            )}
          >
            {text.run.state(state)}
          </strong>
          {adapter.simulated ? <SimulatedTag /> : null}
        </p>
        {old ? <p className="text-muted">{lost ? text.run.pageOld : text.run.old}</p> : null}
        {launch?.reason ? <p>{text.run.reason(launch.reason)}</p> : null}
        {launch && (state === 'QUEUED' || state === 'DISPATCHED') ? (
          <p className="text-muted">{text.run.queued(launch.expiresAt)}</p>
        ) : null}
        {state === 'STARTING' && launch?.state === 'executing' ? (
          <p className="text-muted">{text.run.starting}</p>
        ) : null}
      </div>
      {finding ? (
        <Notice>
          <p>{text.run.finding}</p>
        </Notice>
      ) : unresolved ? (
        <Notice
          tone="warning"
          {...(state === 'UNKNOWN' ? {} : { title: text.run.state('UNKNOWN') })}
        >
          <p>{state === 'UNKNOWN' ? text.run.unknown : text.run.unidentified}</p>
          {attachable && !attaches ? <p>{text.run.attachOwner(owner)}</p> : null}
        </Notice>
      ) : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <Fact label={text.agent.title}>{text.agent.name(agentType)}</Fact>
        <Fact label={text.agent.host}>
          {host.label}, {text.agent.hostStatus(host.status)}.{' '}
          {owner ? text.hosts.owner(owner) : null}
        </Fact>
        <Fact label={text.agent.repository}>{repositoryRef}</Fact>
        <Fact label={text.run.requestedBy}>
          {text.run.requested(requestedBy.displayName, run.createdAt, now)}
        </Fact>
        <Fact label={text.run.attempt}>{attempt}</Fact>
      </dl>
      {detail ? <OrderList run={detail} now={now} /> : null}
      {problem ? (
        <Notice tone="warning">
          <p>
            {text.run.detailFailed} {describeError(problem)}
          </p>
        </Notice>
      ) : null}
      {orders ? <OrderObstacles run={orders} host={target} /> : null}
      {open === 'message' && orders ? (
        <SendMessage orgId={orgId} run={orders} changes={changes} onClose={() => show(null)} />
      ) : open === 'stop' && orders ? (
        <StopAgent orgId={orgId} run={orders} changes={changes} onClose={() => show(null)} />
      ) : open === 'attach' && attaches ? (
        <Attach
          orgId={orgId}
          run={run}
          now={now}
          busy={attach.isPending}
          onAttach={attach.mutate}
          onCancel={() => show(null)}
        />
      ) : open === 'close' && closes ? (
        <Notice
          tone="warning"
          role="alert"
          title={withdraws ? text.run.withdrawTitle : text.run.closeTitle}
          actions={
            <>
              <Button autoFocus disabled={close.isPending} onClick={() => show(null)}>
                {text.form.cancel}
              </Button>
              {outcomes.map((outcome) => (
                <Button
                  key={outcome}
                  disabled={close.isPending}
                  onClick={() => close.mutate(outcome)}
                >
                  {close.isPending && close.variables === outcome
                    ? text.run.closing
                    : withdraws
                      ? text.run.withdraw
                      : text.run.outcome(outcome)}
                </Button>
              ))}
            </>
          }
        >
          <p>{withdraws ? text.run.withdrawBody : text.run.closeBody}</p>
        </Notice>
      ) : attaches || closes || messages || stops ? (
        <div className="flex flex-wrap gap-2">
          {messages ? <Button onClick={() => show('message')}>{text.run.message}</Button> : null}
          {stops ? <Button onClick={() => show('stop')}>{text.run.stop}</Button> : null}
          {attaches ? <Button onClick={() => show('attach')}>{text.run.attach}</Button> : null}
          {closes ? (
            <Button onClick={() => show('close')}>
              {withdraws ? text.run.withdraw : text.run.close}
            </Button>
          ) : null}
        </div>
      ) : null}
      {outcomes.length > 0 && !closes ? (
        <p className="text-muted">{role === 'viewer' ? text.run.viewer : text.run.closeOthers}</p>
      ) : null}
      {attach.isPending || ended ? null : (
        <ChangeProblem
          error={attach.error}
          says={{
            not_found: text.agent.linkGone,
            forbidden: text.run.attachOwner(owner),
            already_linked: text.run.attachTaken,
            invalid_transition: text.run.changed,
          }}
          uncertain={text.run.attachUncertain}
        />
      )}
      {close.isPending || ended ? null : (
        <ChangeProblem
          error={close.error}
          says={{
            forbidden: text.run.closeForbidden,
            invalid_transition: text.run.changed,
          }}
          uncertain={text.run.closeUncertain}
        />
      )}
    </>
  );
}

function Attach({
  orgId,
  run,
  now,
  busy,
  onAttach,
  onCancel,
}: {
  orgId: string;
  run: Run;
  now: number;
  busy: boolean;
  onAttach: (sessionId: string) => void;
  onCancel: () => void;
}) {
  const hosts = useHosts(orgId);
  const problem = queryProblem(hosts);
  const host = hosts.data?.find(({ id }) => id === run.host.id);
  const cancel = (
    <Button autoFocus disabled={busy} onClick={onCancel}>
      {text.form.cancel}
    </Button>
  );
  return (
    <div className="grid gap-3 rounded-sm border border-line bg-ground p-3">
      <p>{text.run.attachBody}</p>
      <ListProblem problem={problem} />
      {host ? (
        <HostAgents
          orgId={orgId}
          host={host}
          now={now}
          busy={busy}
          run={{ taskId: run.taskId, adapterType: run.adapter.type }}
          submit={text.run.attachSubmit}
          submitting={text.run.attaching}
          onLink={onAttach}
          // Said below, where it stays if the panel closes.
          problem={() => null}
          cancel={cancel}
        />
      ) : (
        <>
          {hosts.data ? <p>{text.run.attachRevoked}</p> : problem ? null : <Loading />}
          <div className="flex justify-end">{cancel}</div>
        </>
      )}
    </div>
  );
}

interface Target {
  host: Host;
  adapterType: string;
  simulated: boolean;
  repositoryRef: string;
  agentType: string;
}

/** What the person confirms. With another task, target or confirmation, another key. */
interface Confirmation {
  key: string;
  task: Task;
  target: Target;
}

function Launch({ organization, taskId, members, changes }: TaskRunsProps & { changes: Changes }) {
  const { id: orgId } = organization;
  const api = useApi();
  const queryClient = useQueryClient();
  const hosts = useHosts(orgId);
  const task = useTask(orgId, taskId).data?.task;
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [changed, setChanged] = useState(false);

  const launch = useMutation({
    onMutate: () => {
      changes.onMutate();
      setChanged(false);
    },
    mutationFn: ({ key, task: { version }, target }: Confirmation) =>
      api.createRun(
        orgId,
        taskId,
        {
          schemaVersion: PROTOCOL_VERSION,
          expectedVersion: version,
          hostId: target.host.id,
          adapterType: target.adapterType,
          repositoryRef: target.repositoryRef,
          agentType: target.agentType,
        },
        key,
      ),
    onSuccess: () => changes.finish(text.run.requestedDone),
    onError: async (error, sent) => {
      changes.onError(error);
      // What it allows may have changed too.
      void queryClient.invalidateQueries({ queryKey: queryKeys.hosts(orgId) });
      if (!hasCode(error, 'version_conflict')) return;
      const { task: latest } = await queryClient.fetchQuery({
        queryKey: queryKeys.task(orgId, taskId),
        queryFn: ({ signal }) => api.getTask(orgId, taskId, signal),
        staleTime: 0,
      });
      setConfirmation({ key: crypto.randomUUID(), task: latest, target: sent.target });
      setChanged(true);
    },
  });

  const problem = queryProblem(hosts);
  const all = problem && !keepsData(problem) ? undefined : hosts.data;
  if (!all || !task) return problem ? <ListProblem problem={problem} /> : <Loading />;

  if (confirmation) {
    const { target, task: shown } = confirmation;
    const { host } = target;
    const owner = members?.find(({ userId }) => userId === host.ownerUserId)?.displayName;
    return (
      <div className="grid gap-3 rounded-sm border border-line bg-ground p-3">
        <div>
          <h4 className="font-semibold">{text.run.confirmTitle}</h4>
          <p>{text.run.confirmBody(host.label, owner)}</p>
        </div>
        {changed ? (
          <Notice tone="warning" role="alert">
            <p>{text.run.taskChanged}</p>
          </Notice>
        ) : null}
        {/* The exact text, without any format: it is what the agent receives. */}
        <div
          tabIndex={0}
          role="group"
          aria-label={text.form.description}
          className="max-h-60 overflow-y-auto rounded-sm border border-line bg-white px-2 py-1.5 whitespace-pre-wrap"
        >
          <p className="font-semibold">{shown.title}</p>
          {shown.description}
        </div>
        <p className="text-muted">{text.run.savedOnly}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          <Fact label={text.agent.title}>{text.agent.name(target.agentType)}</Fact>
          <Fact label={text.agent.repository}>{target.repositoryRef}</Fact>
          <Fact label={text.run.tool}>
            {target.adapterType} {target.simulated ? <SimulatedTag /> : null}
          </Fact>
        </dl>
        {target.simulated ? <p>{text.run.simulatedTool}</p> : null}
        {launch.isPending || changed ? null : (
          <ChangeProblem
            error={launch.error}
            says={{ forbidden: text.run.launchForbidden }}
            uncertain={text.run.launchUncertain}
          />
        )}
        <div className="flex justify-end gap-2">
          <Button
            autoFocus
            disabled={launch.isPending}
            onClick={() => {
              launch.reset();
              setChanged(false);
              setConfirmation(null);
            }}
          >
            {text.run.back}
          </Button>
          <Button
            variant="primary"
            disabled={launch.isPending}
            onClick={() => launch.mutate(confirmation)}
          >
            {launch.isPending ? text.run.confirming : text.run.confirm}
          </Button>
        </div>
      </div>
    );
  }

  const able = all.filter((host) => launchObstacle(host) === null);
  if (able.length === 0) {
    return (
      <>
        <ListProblem problem={problem} />
        {all.length === 0 ? (
          <p className="text-muted">{text.run.noHosts}</p>
        ) : (
          <div className="text-muted">
            <p>{text.run.noneAble}</p>
            <ul className="max-h-40 list-disc overflow-y-auto pl-5">
              {all.map((host) => (
                <li key={host.id}>{text.run.obstacle(host.label, launchObstacle(host)!)}</li>
              ))}
            </ul>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <ListProblem problem={problem} />
      {open ? (
        <ChooseTarget
          hosts={all}
          onCancel={() => setOpen(false)}
          onChosen={(target) => setConfirmation({ key: crypto.randomUUID(), task, target })}
        />
      ) : (
        <Button className="justify-self-start" onClick={() => setOpen(true)}>
          {text.run.launch}
        </Button>
      )}
    </>
  );
}

/** Only what can be done now. The hosts that cannot are listed with the reason. */
function ChooseTarget({
  hosts,
  onCancel,
  onChosen,
}: {
  hosts: readonly Host[];
  onCancel: () => void;
  onChosen: (target: Target) => void;
}) {
  const [chosen, setChosen] = useState({ host: '', repository: '', agent: '', adapter: '' });
  const able = hosts.filter((host) => launchObstacle(host) === null);
  // Whatever is no longer possible falls back to the first that is.
  const host = able.find(({ id }) => id === chosen.host) ?? able[0]!;
  const repositories = launchRepositories(host);
  const repository =
    repositories.find(({ repositoryRef }) => repositoryRef === chosen.repository) ??
    repositories[0]!;
  const agentType =
    repository.agentTypes.find((type) => type === chosen.agent) ?? repository.agentTypes[0]!;
  const adapters = launchAdapters(host);
  const adapter = adapters.find((one) => one.adapterType === chosen.adapter) ?? adapters[0]!;
  const choose = (change: Partial<typeof chosen>) =>
    setChosen((current) => ({ ...current, ...change }));
  return (
    <div className="grid gap-3 rounded-sm border border-line bg-ground p-3">
      <Choose
        autoFocus
        label={text.agent.host}
        value={host.id}
        onChange={(value) => choose({ host: value })}
        options={hosts.map((one) => {
          const obstacle = launchObstacle(one);
          return obstacle
            ? { value: one.id, label: text.run.obstacle(one.label, obstacle), disabled: true }
            : { value: one.id, label: one.label };
        })}
      />
      <Choose
        label={text.agent.repository}
        value={repository.repositoryRef}
        onChange={(value) => choose({ repository: value })}
        options={repositories.map(({ repositoryRef }) => ({ value: repositoryRef }))}
      />
      <Choose
        label={text.agent.title}
        value={agentType}
        onChange={(value) => choose({ agent: value })}
        options={repository.agentTypes.map((value) => ({ value }))}
      />
      <Choose
        label={text.run.tool}
        hint={adapter.simulated ? text.run.simulatedTool : undefined}
        value={adapter.adapterType}
        onChange={(value) => choose({ adapter: value })}
        options={adapters.map(({ adapterType, simulated }) => ({
          value: adapterType,
          label: simulated ? `${adapterType} (${text.agent.simulated})` : adapterType,
        }))}
      />
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>{text.form.cancel}</Button>
        <Button
          onClick={() =>
            onChosen({
              host,
              adapterType: adapter.adapterType,
              simulated: adapter.simulated,
              repositoryRef: repository.repositoryRef,
              agentType,
            })
          }
        >
          {text.run.review}
        </Button>
      </div>
    </div>
  );
}

const Choose = ({
  label,
  hint,
  value,
  options,
  autoFocus,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  value: string;
  options: { value: string; label?: string; disabled?: boolean }[];
  autoFocus?: boolean;
  onChange: (value: string) => void;
}) => (
  <Field label={label} hint={hint}>
    {(control) => (
      <Select
        {...control}
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label ?? option.value}
          </option>
        ))}
      </Select>
    )}
  </Field>
);
