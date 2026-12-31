import { ProjectSettingsScreen } from '../../../../../../features/project/project-settings-screen';

export default async function ProjectSettingsPage({
  params,
}: PageProps<'/org/[slug]/project/[projectId]/settings'>) {
  const { slug, projectId } = await params;
  return <ProjectSettingsScreen slug={slug} projectId={projectId} />;
}
