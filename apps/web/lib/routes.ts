export const boardPath = (slug: string, projectId: string) =>
  `/org/${encodeURIComponent(slug)}/project/${encodeURIComponent(projectId)}/board` as const;
