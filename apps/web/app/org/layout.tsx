import type { ReactNode } from 'react';
import { BoardNoticesProvider } from '../../features/board/notices';
import { LiveUpdatesProvider } from '../../lib/api/live';

/** Above the project, so that changing it keeps the pending changes, the notices and the stream. */
export default function OrganizationLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <LiveUpdatesProvider>
      <BoardNoticesProvider>{children}</BoardNoticesProvider>
    </LiveUpdatesProvider>
  );
}
