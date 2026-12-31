import { MembersScreen } from '../../../../../features/organization/members-screen';

export default async function MembersPage({ params }: PageProps<'/org/[slug]/settings/members'>) {
  return <MembersScreen slug={(await params).slug} />;
}
