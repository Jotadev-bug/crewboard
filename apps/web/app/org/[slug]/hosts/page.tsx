import { HostsScreen } from '../../../../features/hosts/hosts-screen';

export default async function HostsPage({ params }: PageProps<'/org/[slug]/hosts'>) {
  return <HostsScreen slug={(await params).slug} />;
}
