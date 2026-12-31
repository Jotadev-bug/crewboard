'use client';

import type { Organization } from '@crewboard/protocol';
import { Button, cx, Notice } from '@crewboard/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef } from 'react';
import { useResetSession } from '../../lib/api/context';
import { ApiError, hasCode, isSignedOut, isTemporary, isUncertain } from '../../lib/api/errors';
import { useLive } from '../../lib/api/live';
import { queryProblem, useConnectionLost, useMe } from '../../lib/api/queries';
import { loginPath, paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { describeError, type Says } from './errors';

export const linkClass = 'font-semibold text-petrol underline underline-offset-2';

/** The top bar. It also notices that someone else signed in, in this or in another tab. */
export function SiteHeader({
  organization,
  actions,
}: {
  organization?: Organization | undefined;
  actions?: ReactNode;
}) {
  const me = useMe();
  const reset = useResetSession();
  const userId = me.data?.id;
  const previous = useRef(userId);
  useEffect(() => {
    if (!userId) return;
    if (previous.current && previous.current !== userId) reset();
    previous.current = userId;
  }, [userId, reset]);

  return (
    <header className="on-petrol flex min-h-11 flex-wrap items-center justify-between gap-x-4 bg-petrol px-4 text-white">
      <p className="flex min-w-0 items-baseline gap-3">
        <Link href={paths.organizations} className="font-semibold tracking-tight">
          {text.site.name}
        </Link>
        {organization ? (
          <Link
            href={paths.projects(organization.slug)}
            className="truncate text-sm text-white/80 hover:text-white hover:underline"
          >
            {organization.name}
          </Link>
        ) : null}
      </p>
      <div className="flex items-center gap-4 text-sm">
        <nav aria-label={text.header.label} className="flex items-center gap-4">
          {organization ? (
            <>
              <Link href={paths.hosts(organization.slug)} className="py-2 hover:underline">
                {text.header.hosts}
              </Link>
              <Link href={paths.members(organization.slug)} className="py-2 hover:underline">
                {text.header.members}
              </Link>
            </>
          ) : null}
          <Link href={paths.account} className="py-2 hover:underline">
            {text.header.account}
          </Link>
        </nav>
        {actions}
      </div>
    </header>
  );
}

/** Everything that is not the board: one column that scrolls. */
export function PageBody({
  title,
  actions,
  narrow = false,
  children,
}: {
  title: string;
  actions?: ReactNode;
  narrow?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} | ${text.site.name}`;
  }, [title]);
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div
        className={cx('grid gap-6 px-4 py-6', narrow ? 'mx-auto max-w-md' : 'max-w-3xl sm:px-6')}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">{title}</h1>
          {actions}
        </div>
        {children}
      </div>
    </main>
  );
}

export function Section({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx('grid gap-3 border-t border-line pt-4', className)}>
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export const Loading = () => (
  <p role="status" className="text-muted">
    {text.site.loading}
  </p>
);

export function RetryButton({ query }: { query: UseQueryResult<unknown> }) {
  const live = useLive();
  return (
    <Button
      onClick={() => {
        live?.retry();
        void query.refetch({ cancelRefetch: true });
      }}
    >
      {text.error.retry}
    </Button>
  );
}

/** Signing in in another tab keeps what is written in this one, which asks again on coming back. */
export const SignInElsewhere = () => (
  <a href={`${paths.login}?tab`} target="_blank" className={linkClass}>
    {text.load.signInElsewhere}
  </a>
);

/** The data on screen is still worth showing, as old. */
export const keepsData = (problem: Error) => isTemporary(problem) || isSignedOut(problem);

/** Says that what is on screen is old, and why. */
export function StaleNotice({ query }: { query: UseQueryResult<unknown> }) {
  const lost = useConnectionLost(query);
  const problem = queryProblem(query);
  const signedOut = problem !== null && isSignedOut(problem);
  if (!signedOut && !lost) return null;
  return (
    <Notice
      tone="warning"
      title={
        signedOut
          ? text.load.signedOutTitle
          : hasCode(problem, 'rate_limited')
            ? text.connection.busyTitle
            : text.connection.title
      }
      actions={
        <>
          {signedOut ? <SignInElsewhere /> : null}
          <RetryButton query={query} />
        </>
      }
    >
      <p>
        {signedOut
          ? text.load.signedOutStale(query.dataUpdatedAt)
          : text.connection.stale(query.dataUpdatedAt)}
      </p>
    </Notice>
  );
}

export function Message({
  title,
  alert = false,
  action,
  children,
}: {
  title: string;
  alert?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div role={alert ? 'alert' : undefined} className="grid max-w-xl justify-items-start gap-3 p-6">
      <h1 className="text-lg font-semibold">{title}</h1>
      <p>{children}</p>
      {action}
    </div>
  );
}

/** There is nothing on screen to lose, so it goes to the sign-in page and comes back. */
function GoToSignIn() {
  const router = useRouter();
  useEffect(() => {
    router.replace(loginPath(`${window.location.pathname}${window.location.search}`));
  }, [router]);
  return <Message title={text.load.signedOutTitle}>{text.load.signedOutBody}</Message>;
}

export function LoadFailure({
  query,
  problem,
  project = false,
}: {
  query: UseQueryResult<unknown>;
  problem: Error;
  project?: boolean;
}) {
  const code = problem instanceof ApiError ? problem.code : null;
  if (isSignedOut(problem)) return <GoToSignIn />;
  if (code === 'not_found' && project) {
    return <Message title={text.load.projectMissingTitle}>{text.load.projectMissingBody}</Message>;
  }
  return (
    <Message title={text.load.failedTitle} alert action={<RetryButton query={query} />}>
      {describeError(problem)} {isTemporary(problem) ? text.load.retrying : null}{' '}
      {problem instanceof ApiError && problem.requestId
        ? text.error.reference(problem.requestId)
        : null}
    </Message>
  );
}

/** A list inside a page: loading, failed, or its data with a notice if it is old. */
export function Loaded<T>({
  query,
  children,
}: {
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  const problem = queryProblem(query);
  if (query.data !== undefined && (!problem || keepsData(problem))) {
    return (
      <>
        <StaleNotice query={query} />
        {children(query.data)}
      </>
    );
  }
  return problem ? <LoadFailure query={query} problem={problem} /> : <Loading />;
}

/** Why a change was not made, or that nobody knows. */
export function ChangeProblem({
  error,
  says = {},
  uncertain,
}: {
  error: Error | null;
  says?: Says;
  uncertain: string;
}) {
  if (!error) return null;
  if (isUncertain(error)) {
    return (
      <Notice tone="warning" role="alert" title={text.card.uncertain}>
        <p>{uncertain}</p>
      </Notice>
    );
  }
  const signedOut = isSignedOut(error);
  const requestId =
    error instanceof ApiError && error.code === 'internal_error' ? error.requestId : null;
  return (
    <Notice tone="error" role="alert" actions={signedOut ? <SignInElsewhere /> : null}>
      <p>
        {signedOut ? text.form.signedOut : describeError(error, says)}{' '}
        {requestId ? text.error.reference(requestId) : null}
      </p>
    </Notice>
  );
}
