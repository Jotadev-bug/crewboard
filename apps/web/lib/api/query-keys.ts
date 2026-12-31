export const queryKeys = {
  me: ['me'] as const,
  organizations: ['organizations'] as const,
  invitation: (token: string) => ['invitation', token] as const,
  projects: (orgId: string) => ['org', orgId, 'projects'] as const,
  members: (orgId: string) => ['org', orgId, 'members'] as const,
  invitations: (orgId: string) => ['org', orgId, 'invitations'] as const,
  hosts: (orgId: string) => ['org', orgId, 'hosts'] as const,
  board: (orgId: string, projectId: string) => ['org', orgId, 'board', projectId] as const,
  task: (orgId: string, taskId: string) => ['org', orgId, 'task', taskId] as const,
};
