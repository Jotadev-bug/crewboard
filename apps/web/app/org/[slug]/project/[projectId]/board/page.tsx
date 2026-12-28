import { Suspense } from 'react';
import { BoardScreen } from '../../../../../../features/board/board-screen';
import { Providers } from '../../../../../providers';

export default async function BoardPage({
  params,
}: PageProps<'/org/[slug]/project/[projectId]/board'>) {
  const { slug, projectId } = await params;
  return (
    <div className="flex h-dvh flex-col">
      <Suspense>
        <Providers>
          <BoardScreen slug={slug} projectId={projectId} />
        </Providers>
      </Suspense>
    </div>
  );
}
