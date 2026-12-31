'use client';

import Link from 'next/link';
import { useOrganizations } from '../../lib/api/queries';
import { paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { NoOrganizations } from '../shell/organization-gate';
import { linkClass, Loaded, PageBody, SiteHeader } from '../shell/page';

export function OrganizationsScreen() {
  const organizations = useOrganizations();
  return (
    <>
      <SiteHeader />
      {organizations.data?.length === 0 && !organizations.error ? (
        <main>
          <NoOrganizations />
        </main>
      ) : (
        <PageBody title={text.organizations.title}>
          <Loaded query={organizations}>
            {(all) => (
              <ul className="divide-y divide-line border-y border-line">
                {all.map(({ id, name, slug, role }) => (
                  <li
                    key={id}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 py-3"
                  >
                    <Link href={paths.projects(slug)} className={linkClass}>
                      {name}
                    </Link>
                    <span className="text-sm text-muted">{text.role(role)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Loaded>
        </PageBody>
      )}
    </>
  );
}
