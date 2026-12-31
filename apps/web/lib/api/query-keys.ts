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
  board: (orgId: string, projectId: string) => ['org', orgId, 'board', projectId] as const,
  task: (orgId: string, taskId: string) => ['org', orgId, 'task', taskId] as const,
};
