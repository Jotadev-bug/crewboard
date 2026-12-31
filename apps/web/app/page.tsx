import { redirect } from 'next/navigation';
import { paths } from '../lib/routes';

export default function HomePage() {
  redirect(paths.organizations);
}
