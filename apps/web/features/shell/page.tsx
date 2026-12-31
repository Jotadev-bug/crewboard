'use client';

import { Button, cx, Notice } from '@crewboard/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { ApiError, hasCode, isSignedOut, isTemporary, isUncertain } from '../../lib/api/errors';
import { useLive } from '../../lib/api/live';
import { queryProblem, useConnectionLost } from '../../lib/api/queries';
import { loginPath, paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { describeError, type Says } from './errors';
import { Logo } from './site-header';

export const linkClass = 'font-semibold text-ink underline underline-offset-2';

/** Everything that is not the board: one column that scrolls. */
export function PageBody({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  usePageTitle(title);
  return (
    <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="grid max-w-4xl gap-6 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="min-w-0 text-xl font-semibold [overflow-wrap:anywhere]">{title}</h1>
          {actions}
        </div>
        {children}
      </div>
    </main>
  );
}

function usePageTitle(title: string) {
  useEffect(() => {
    document.title = `${title} | ${text.site.name}`;
  }, [title]);
}

/** The pages before coming in, which have no bar: signing in, an invitation, a new password. */
export function EntryPage({ title, children }: { title: string; children: ReactNode }) {
  usePageTitle(title);
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid min-h-full w-full max-w-md content-center gap-6 px-4 py-8">
        <Logo />
        <div className="grid gap-5 rounded-md border border-line bg-surface p-5 sm:p-7">
          <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">{title}</h1>
          {children}
        </div>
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
    <section className={cx('grid gap-3 border-t border-line pt-5', className)}>
      <h2 className="text-lg font-semibold">{title}</h2>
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
      <h1 className="text-xl font-semibold">{title}</h1>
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
