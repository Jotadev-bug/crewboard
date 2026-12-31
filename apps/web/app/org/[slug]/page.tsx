import { redirect } from 'next/navigation';
import { paths } from '../../../lib/routes';

export default async function OrganizationPage({ params }: PageProps<'/org/[slug]'>) {
  redirect(paths.projects((await params).slug));
}
