const segment = encodeURIComponent;

export const paths = {
  login: '/login',
  account: '/account',
  organizations: '/organizations',
  projects: (slug: string) => `/org/${segment(slug)}/projects` as const,
  hosts: (slug: string) => `/org/${segment(slug)}/hosts` as const,
  members: (slug: string) => `/org/${segment(slug)}/settings/members` as const,
  projectSettings: (slug: string, projectId: string) =>
    `/org/${segment(slug)}/project/${segment(projectId)}/settings` as const,
};

export const boardPath = (slug: string, projectId: string) =>
  `/org/${segment(slug)}/project/${segment(projectId)}/board` as const;

/** To the sign-in page, and back here afterwards. */
export const loginPath = (next: string) => `${paths.login}?next=${segment(next)}` as const;

/** Where to go after signing in. Comes from the address, so it must not lead to another site. */
export function nextPath(next: string | null): string {
  const base = 'http://crewboard.invalid';
  if (!next || !URL.canParse(next, base)) return paths.organizations;
  const url = new URL(next, base);
  // A path may still start with `//`, which a browser reads as another host.
  if (url.origin !== base || url.pathname.startsWith('//')) return paths.organizations;
  return `${url.pathname}${url.search}`;
}
