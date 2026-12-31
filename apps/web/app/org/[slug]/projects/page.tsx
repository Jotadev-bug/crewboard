import { ProjectsScreen } from '../../../../features/project/projects-screen';

export default async function ProjectsPage({ params }: PageProps<'/org/[slug]/projects'>) {
  return <ProjectsScreen slug={(await params).slug} />;
}
