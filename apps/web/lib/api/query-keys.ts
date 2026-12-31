export const queryKeys = {
  me: ['me'] as const,
  organizations: ['organizations'] as const,
  invitation: (token: string) => ['invitation', token] as const,
  projects: (orgId: string) => ['org', orgId, 'projects'] as const,
  members: (orgId: string) => ['org', orgId, 'members'] as const,
  invitations: (orgId: string) => ['org', orgId, 'invitations'] as const,
  hosts: (orgId: string) => ['org', orgId, 'hosts'] as const,
  /** Every list of sessions: a change of one may show in several. */
  sessions: (orgId: string) => ['org', orgId, 'sessions'] as const,
  projectSessions: (orgId: string, projectId: string) =>
    ['org', orgId, 'sessions', 'project', projectId] as const,
  hostSessions: (orgId: string, hostId: string) =>
    ['org', orgId, 'sessions', 'host', hostId] as const,
  /** Who has grants on a host. Apart from the hosts, which are read every few seconds. */
  grants: (orgId: string) => ['org', orgId, 'grants'] as const,
  hostGrants: (orgId: string, hostId: string) => ['org', orgId, 'grants', hostId] as const,
  /** Every list and detail of runs: a change of one shows in several. */
  runs: (orgId: string) => ['org', orgId, 'runs'] as const,
  projectRuns: (orgId: string, projectId: string) =>
    ['org', orgId, 'runs', 'project', projectId] as const,
  taskRuns: (orgId: string, taskId: string) => ['org', orgId, 'runs', 'task', taskId] as const,
  run: (orgId: string, runId: string) => ['org', orgId, 'runs', 'run', runId] as const,
  board: (orgId: string, projectId: string) => ['org', orgId, 'board', projectId] as const,
  /** The references of a task and the last decision about it. */
  reviews: (orgId: string) => ['org', orgId, 'reviews'] as const,
  taskReview: (orgId: string, taskId: string) => ['org', orgId, 'reviews', taskId] as const,
  repositories: (orgId: string, projectId: string) =>
    ['org', orgId, 'repositories', projectId] as const,
  task: (orgId: string, taskId: string) => ['org', orgId, 'task', taskId] as const,
};
