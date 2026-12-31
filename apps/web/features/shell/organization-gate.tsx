'use client';

import type { Organization } from '@crewboard/protocol';
import type { ReactNode } from 'react';
import { queryProblem, useOrganizations } from '../../lib/api/queries';
import { isTemporary } from '../../lib/api/errors';
import { text } from '../../lib/text';
import { keepsData, LoadFailure, Loading, Message } from './page';
import { SiteHeader } from './site-header';

export interface OrganizationGateProps {
  slug: string;
  /** Shown above whatever takes the place of the page. */
  notices?: ReactNode;
  loading?: ReactNode;
  /** With its own AppShell. */
  children: (organization: Organization) => ReactNode;
}

export const NoOrganizations = () => (
  <Message title={text.load.noOrganizationsTitle}>{text.load.noOrganizationsBody}</Message>
);

/** The address has the slug; the API needs the id. Only knows the organizations of the person. */
export function OrganizationGate({ slug, notices, loading, children }: OrganizationGateProps) {
  const organizations = useOrganizations();
  const problem = queryProblem(organizations);
  const organization = organizations.data?.find((candidate) => candidate.slug === slug);
  if (organization && (!problem || keepsData(problem))) return children(organization);
  return (
    <>
      <SiteHeader />
      <main className="flex min-h-0 flex-1 flex-col">
        {notices}
        {problem && (!organizations.data || !isTemporary(problem)) ? (
          <LoadFailure query={organizations} problem={problem} />
        ) : !organizations.data ? (
          (loading ?? (
            <div className="p-6">
              <Loading />
            </div>
          ))
        ) : organizations.data.length === 0 ? (
          <NoOrganizations />
        ) : (
          <Message title={text.load.organizationMissingTitle}>
            {text.load.organizationMissingBody}
          </Message>
        )}
      </main>
    </>
  );
}
