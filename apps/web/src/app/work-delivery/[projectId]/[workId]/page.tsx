import { Delivery } from "./delivery";

export default async function Page({
  params
}: {
  params: Promise<{ projectId: string; workId: string }>;
}) {
  const { projectId, workId } = await params;
  return <Delivery key={`${projectId}/${workId}`} projectId={projectId} workId={workId} />;
}
