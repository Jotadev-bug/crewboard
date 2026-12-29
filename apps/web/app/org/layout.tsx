import { type ReactNode, Suspense } from 'react';
import { BoardNoticesProvider } from '../../features/board/notices';
import { Providers } from '../providers';

/** Above the project, so that changing it keeps the data, the pending changes and the notices. */
export default function OrganizationLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="flex h-dvh flex-col">
      <Providers>
        <BoardNoticesProvider>
          <Suspense>{children}</Suspense>
        </BoardNoticesProvider>
      </Providers>
    </div>
  );
}
