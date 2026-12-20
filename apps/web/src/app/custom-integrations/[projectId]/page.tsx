import { ConnectorBuilder } from "./builder";

export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <ConnectorBuilder key={projectId} projectId={projectId} />;
}
