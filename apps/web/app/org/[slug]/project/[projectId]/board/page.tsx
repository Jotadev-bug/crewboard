import { BoardScreen } from '../../../../../../features/board/board-screen';

export default async function BoardPage({
  params,
}: PageProps<'/org/[slug]/project/[projectId]/board'>) {
  const { slug, projectId } = await params;
  return <BoardScreen slug={slug} projectId={projectId} />;
}
