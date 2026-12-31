'use client';

import {
  CreateRepositoryRequestSchema,
  LIMITS,
  PROTOCOL_VERSION,
  type Repository,
} from '@crewboard/protocol';
import { Button, Field, Notice, TextInput } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../lib/api/context';
import { queryKeys, useRepositories } from '../../lib/api/queries';
import { text } from '../../lib/text';
import { ChangeProblem, Loaded, Section } from '../shell/page';

/** Of what people copy: the page, or the address to clone it. */
const remoteOf = (typed: string) =>
  typed
    .trim()
    .replace(/^https:\/\//i, '')
    .replace(/\/$/, '')
    .replace(/\.git$/i, '');

const requestOf = (typed: string) =>
  CreateRepositoryRequestSchema.safeParse({
    schemaVersion: PROTOCOL_VERSION,
    canonicalRemote: remoteOf(typed),
  }).data;

/** Which repositories the references of the tasks can point to (ADR-012). Only for admins. */
export function Repositories({ orgId, projectId }: { orgId: string; projectId: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const query = useRepositories(orgId, projectId);
  const [typed, setTyped] = useState('');
  const [checked, setChecked] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const options = {
    onMutate: () => setDone(null),
    // There is no event for this.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.repositories(orgId, projectId) }),
  };
  const add = useMutation({
    ...options,
    mutationFn: (body: NonNullable<ReturnType<typeof requestOf>>) =>
      api.createRepository(orgId, projectId, body),
    onSuccess: ({ repository }) => {
      setTyped('');
      setChecked(false);
      setDone(text.repositories.added(repository.canonicalRemote));
    },
  });
  const remove = useMutation({
    ...options,
    mutationFn: ({ id }: Repository) => api.deleteRepository(orgId, projectId, id),
    onSuccess: (_, { canonicalRemote }) => setDone(text.repositories.removed(canonicalRemote)),
  });
  const busy = add.isPending || remove.isPending;
  const body = requestOf(typed);
  return (
    <Section title={text.repositories.title}>
      <p>{text.repositories.body}</p>
      <p role="status" className="text-sm text-muted empty:hidden">
        {done}
      </p>
      <Loaded query={query}>
        {(repositories) => (
          <>
            {repositories.length === 0 ? (
              <p>{text.repositories.empty}</p>
            ) : (
              <ul className="divide-y divide-line rounded-md border border-line bg-surface px-4">
                {repositories.map((repository) => (
                  <li key={repository.id} className="py-3">
                    <Row
                      orgId={orgId}
                      projectId={projectId}
                      repository={repository}
                      busy={busy}
                      onRemove={() => remove.mutate(repository)}
                    />
                  </li>
                ))}
              </ul>
            )}
            {remove.isPending ? null : (
              <ChangeProblem error={remove.error} uncertain={text.repositories.uncertain} />
            )}
            {repositories.length >= LIMITS.repositoriesPerProject ? (
              <p className="text-sm text-muted">{text.repositories.limit}</p>
            ) : (
              <form
                noValidate
                className="grid items-start gap-3 sm:grid-cols-[1fr_auto]"
                onSubmit={(event) => {
                  event.preventDefault();
                  setChecked(true);
                  if (body && !busy) add.mutate(body);
                }}
              >
                <Field
                  label={text.repositories.name}
                  hint={text.repositories.hint}
                  error={checked && !body ? text.repositories.invalid : undefined}
                >
                  {(control) => (
                    <TextInput
                      {...control}
                      autoComplete="off"
                      spellCheck={false}
                      value={typed}
                      onChange={(event) => {
                        setTyped(event.target.value);
                        setChecked(false);
                      }}
                    />
                  )}
                </Field>
                <Button type="submit" disabled={busy} className="justify-self-start sm:mt-5.5">
                  {add.isPending ? text.repositories.adding : text.repositories.add}
                </Button>
              </form>
            )}
            {add.isPending ? null : (
              <ChangeProblem
                error={add.error}
                says={{
                  validation_failed: text.repositories.refused,
                  limit_reached: text.repositories.limit,
                }}
                uncertain={text.repositories.uncertain}
              />
            )}
          </>
        )}
      </Loaded>
    </Section>
  );
}

function Row({
  orgId,
  projectId,
  repository: { id, canonicalRemote },
  busy,
  onRemove,
}: {
  orgId: string;
  projectId: string;
  repository: Repository;
  busy: boolean;
  onRemove: () => void;
}) {
  const api = useApi();
  const webhook = useMutation({
    mutationFn: () => api.getRepositoryWebhook(orgId, projectId, id),
    // The secret is only kept while it is on screen.
    gcTime: 0,
  });
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 font-semibold [overflow-wrap:anywhere]">{canonicalRemote}</p>
        <div className="flex flex-wrap gap-2">
          {webhook.data ? (
            <Button
              aria-label={text.repositories.hideOf(canonicalRemote)}
              onClick={() => webhook.reset()}
            >
              {text.repositories.hide}
            </Button>
          ) : (
            <Button
              aria-label={text.repositories.showOf(canonicalRemote)}
              disabled={webhook.isPending}
              onClick={() => webhook.mutate()}
            >
              {text.repositories.show}
            </Button>
          )}
          <Button
            aria-label={text.repositories.removeOf(canonicalRemote)}
            disabled={busy}
            onClick={onRemove}
          >
            {text.repositories.remove}
          </Button>
        </div>
      </div>
      <ChangeProblem error={webhook.error} uncertain={text.repositories.showUncertain} />
      {webhook.data ? (
        <Notice title={text.repositories.webhook}>
          {webhook.data.webhook ? (
            <div className="grid gap-3 py-1">
              <p>{text.repositories.webhookBody}</p>
              <Copyable label={text.repositories.url} value={webhook.data.webhook.url} />
              <Copyable label={text.repositories.secret} value={webhook.data.webhook.secret} />
              <ul className="list-disc pl-5">
                {text.repositories.choices.map((choice) => (
                  <li key={choice}>{choice}</li>
                ))}
              </ul>
              <p>{text.repositories.secretBody}</p>
            </div>
          ) : (
            <p>{text.repositories.webhookOff}</p>
          )}
        </Notice>
      ) : null}
    </div>
  );
}

const Copyable = ({ label, value }: { label: string; value: string }) => {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      // Undefined without https, except on localhost.
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <Field label={label} error={copied === false ? text.repositories.copyFailed : undefined}>
          {(control) => (
            <TextInput
              {...control}
              readOnly
              value={value}
              onFocus={(event) => event.target.select()}
            />
          )}
        </Field>
      </div>
      <Button aria-label={text.repositories.copyOf(label)} onClick={() => void copy()}>
        {copied ? text.repositories.copied : text.repositories.copy}
      </Button>
    </div>
  );
};
