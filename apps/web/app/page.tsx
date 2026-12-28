import Link from 'next/link';
import { DEMO_ORG_SLUG, DEMO_PROJECT_ID } from '../lib/api/memory/demo-data';
import { boardPath } from '../lib/routes';
import { text } from '../lib/text';

export default function HomePage() {
  return (
    <main className="grid max-w-xl justify-items-start gap-3 p-6">
      <h1 className="text-lg font-semibold">{text.site.name}</h1>
      <p>{text.site.homeBody}</p>
      {process.env.NODE_ENV === 'production' ? (
        <p className="text-muted">{text.site.notConnectedBody}</p>
      ) : (
        <Link
          href={boardPath(DEMO_ORG_SLUG, DEMO_PROJECT_ID)}
          className="font-semibold text-petrol underline underline-offset-2"
        >
          {text.site.openDemo}
        </Link>
      )}
    </main>
  );
}
