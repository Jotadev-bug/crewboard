'use client';

import type { CreatePairingCodeResponse, Organization } from '@crewboard/protocol';
import { Button, Notice } from '@crewboard/ui';
import { useMutation } from '@tanstack/react-query';
import { useApi } from '../../lib/api/context';
import { text } from '../../lib/text';
import { useNow } from '../board/use-now';
import { ChangeProblem, Section } from '../shell/page';

export function PairHost({ organization }: { organization: Organization }) {
  const api = useApi();
  const create = useMutation({
    mutationFn: () => api.createPairingCode(organization.id),
    // The code is only kept while it is on screen.
    gcTime: 0,
  });
  return (
    <Section title={text.hosts.pairTitle}>
      <p>{text.hosts.pairBody}</p>
      <Button
        variant={create.data ? 'secondary' : 'primary'}
        disabled={create.isPending}
        onClick={() => create.mutate()}
        className="justify-self-start"
      >
        {create.isPending
          ? text.hosts.generating
          : create.data
            ? text.hosts.generateAgain
            : text.hosts.generate}
      </Button>
      <ChangeProblem error={create.error} uncertain={text.hosts.generateUncertain} />
      {create.data ? <PairingCode created={create.data} /> : null}
    </Section>
  );
}

/** The commands are the ones of apps/connector/README.md. The code is typed, never an argument. */
function PairingCode({ created: { code, expiresAt } }: { created: CreatePairingCodeResponse }) {
  const now = useNow(5_000);
  const steps = [
    [text.hosts.stepBuild, 'pnpm turbo run build --filter=@crewboard/connector'],
    [
      text.hosts.stepPair,
      `pnpm --filter @crewboard/connector crewboard pair --server ${window.location.origin}`,
    ],
    [text.hosts.stepStart, 'pnpm --filter @crewboard/connector crewboard start'],
  ] as const;
  return (
    <>
      <Notice title={text.hosts.code}>
        <p className="py-1 font-mono text-lg font-semibold select-all">{code}</p>
        <p>
          {text.hosts.expires(expiresAt, now)} {text.hosts.codeBody}
        </p>
      </Notice>
      <p>{text.hosts.stepsTitle}</p>
      <ol className="grid list-decimal gap-3 pl-5">
        {steps.map(([step, command]) => (
          <li key={command}>
            {step}
            <code className="mt-1 block rounded-sm border border-line bg-ground px-2 py-1 font-mono text-sm select-all [overflow-wrap:anywhere]">
              {command}
            </code>
          </li>
        ))}
      </ol>
      <p>{text.hosts.stepsEnd}</p>
    </>
  );
}
