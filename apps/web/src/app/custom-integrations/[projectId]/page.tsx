import { ConnectorBuilder } from "./builder";

export default async function Page({
  params,
  searchParams
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ preset?: string | string[] }>;
}) {
  const { projectId } = await params;
  const initialGitLab = (await searchParams).preset === "gitlab";
  return (
    <ConnectorBuilder
      key={JSON.stringify([projectId, initialGitLab])}
      projectId={projectId}
      initialGitLab={initialGitLab}
    />
  );
}
