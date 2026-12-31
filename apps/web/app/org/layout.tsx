import type { ReactNode } from 'react';
import { BoardNoticesProvider } from '../../features/board/notices';

/** Above the project, so that changing it keeps the pending changes and the notices. */
export default function OrganizationLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <BoardNoticesProvider>{children}</BoardNoticesProvider>;
}
