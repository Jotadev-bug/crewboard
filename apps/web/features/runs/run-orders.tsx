'use client';

import {
  type Host,
  PROTOCOL_VERSION,
  type RunDetail,
  SendRunMessageRequestSchema,
} from '@crewboard/protocol';
import { Button, Field, Notice, TextArea } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useApi } from '../../lib/api/context';
import { queryKeys } from '../../lib/api/queries';
import { orderObstacle, type OrderKind, takesOrders } from '../../lib/runs';
import { text } from '../../lib/text';
import type { Says } from '../shell/errors';
import { ChangeProblem } from '../shell/page';
import type { Changes } from './task-runs';

const KINDS: readonly OrderKind[] = ['send_message', 'cancel_agent'];

const SAYS: Says = {
  forbidden: text.run.orderForbidden,
  invalid_transition: text.run.changed,
  limit_reached: text.run.orderLimit,
};

/** What was asked of the agent after its launch, and how far each one got. Newest first. */
export function OrderList({ run, now }: { run: RunDetail; now: number }) {
  const orders = run.commands.filter(({ kind }) => kind !== 'launch_agent');
  if (orders.length === 0) return null;
  return (
    <div>
      <h4 className="font-semibold">{text.run.orders}</h4>
      <ul className="grid max-h-40 gap-0.5 overflow-y-auto">
        {orders.map((command) => (
          <li key={command.id} className={command.state === 'unknown' ? 'text-alarm' : undefined}>
            {text.run.order(command, now)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Why the agent cannot be asked for something. The same reason is said once. */
export function OrderObstacles({ run, host }: { run: RunDetail; host: Host | undefined }) {
  if (!takesOrders(run)) return null;
  const reasons = KINDS.map((kind) => orderObstacle(kind, run, host));
  return [...new Set(reasons)].map((reason) =>
    reason ? (
      <p key={reason} className="text-muted">
        {text.run.cannotOrder(
          KINDS.filter((_, index) => reasons[index] === reason),
          reason,
        )}
      </p>
    ) : null,
  );
}

interface OrderProps {
  orgId: string;
  run: RunDetail;
  changes: Changes;
  onClose: () => void;
}

function useOrder<T>(
  { orgId, changes, onClose }: OrderProps,
  message: string,
  ask: (input: T) => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ask,
    onMutate: changes.onMutate,
    onError: (error) => {
      changes.onError(error);
      // What it allows may have changed too.
      void queryClient.invalidateQueries({ queryKey: queryKeys.hosts(orgId) });
    },
    onSuccess: async () => {
      await changes.finish(message);
      onClose();
    },
  });
}

export function SendMessage(props: OrderProps) {
  const { orgId, run, onClose } = props;
  const api = useApi();
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  /** The same text again is the same request. Another text, or opening this again, is another. */
  const sent = useRef({ message: '', key: '' });
  const send = useOrder(props, text.run.messageDone, (message: string) => {
    if (sent.current.message !== message) sent.current = { message, key: crypto.randomUUID() };
    return api.sendRunMessage(
      orgId,
      run.id,
      { schemaVersion: PROTOCOL_VERSION, message },
      sent.current.key,
    );
  });
  const submit = () => {
    const body = SendRunMessageRequestSchema.safeParse({
      schemaVersion: PROTOCOL_VERSION,
      message: draft,
    });
    setInvalid(!body.success);
    if (body.success) send.mutate(body.data.message);
  };
  return (
    <div className="grid gap-3 rounded-sm border border-line bg-ground p-3">
      <Field
        label={text.run.messageLabel}
        hint={text.run.messageHint(run.host.label)}
        error={invalid ? text.run.messageInvalid : undefined}
      >
        {(control) => (
          <TextArea
            {...control}
            autoFocus
            rows={4}
            value={draft}
            readOnly={send.isPending}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
          />
        )}
      </Field>
      {run.adapter.simulated ? <p>{text.run.simulatedOrder}</p> : null}
      {send.isPending ? null : (
        <ChangeProblem error={send.error} says={SAYS} uncertain={text.run.messageUncertain} />
      )}
      <div className="flex justify-end gap-2">
        <Button disabled={send.isPending} onClick={onClose}>
          {text.form.cancel}
        </Button>
        <Button variant="primary" disabled={send.isPending} onClick={submit}>
          {send.isPending ? text.run.messageSending : text.run.messageSubmit}
        </Button>
      </div>
    </div>
  );
}

export function StopAgent(props: OrderProps) {
  const { orgId, run, onClose } = props;
  const api = useApi();
  const [key] = useState(() => crypto.randomUUID());
  const stop = useOrder<void>(props, text.run.stopDone, () => api.cancelRun(orgId, run.id, key));
  return (
    <>
      <Notice
        tone="warning"
        role="alert"
        title={text.run.stopTitle}
        actions={
          <>
            <Button autoFocus disabled={stop.isPending} onClick={onClose}>
              {text.form.cancel}
            </Button>
            <Button disabled={stop.isPending} onClick={() => stop.mutate()}>
              {stop.isPending ? text.run.stopping : text.run.stop}
            </Button>
          </>
        }
      >
        <p>{text.run.stopBody(run.host.label)}</p>
        {run.adapter.simulated ? <p>{text.run.simulatedOrder}</p> : null}
      </Notice>
      {stop.isPending ? null : (
        <ChangeProblem error={stop.error} says={SAYS} uncertain={text.run.attachUncertain} />
      )}
    </>
  );
}
