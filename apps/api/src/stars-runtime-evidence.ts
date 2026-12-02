import type { applyStarsMissionEvent } from "@cosmora/core";
import { WorkDagConflict } from "@cosmora/db";
import type { WorkDagCoordinator } from "./work-dag-coordinator.js";

const planMutations = new Set([
  "brief",
  "plan",
  "assign",
  "fail",
  "replace",
  "handoff",
  "pause",
  "resume",
  "cancel"
]);

export function checkDelegatedStarsEvidence(
  dag: WorkDagCoordinator | undefined,
  binding: { graph_id: string; project_id: string },
  owner: string,
  mission: Parameters<typeof applyStarsMissionEvent>[0],
  event: Parameters<typeof applyStarsMissionEvent>[1]
): void {
  if (planMutations.has(event.type)) throw new WorkDagConflict("STARS_USE_WORK_PLAN");
  if (
    event.type !== "result" &&
    event.type !== "verify" &&
    event.type !== "combine" &&
    event.type !== "accept"
  )
    return;
  const graph = dag?.get(binding.graph_id, owner, binding.project_id);
  if (!dag || !graph) throw new WorkDagConflict("STARS_RUN_NOT_FOUND");
  const { files } = dag.results(graph.id, owner);
  const verifiedRefs = new Map<string, Set<string>>();
  for (const file of files) {
    const refs = verifiedRefs.get(file.node_id) ?? new Set<string>();
    refs.add(`work:${graph.id}:${file.id}`);
    verifiedRefs.set(file.node_id, refs);
  }
  const hasEvidence = (agent: string, reference?: string | null) =>
    !!reference && verifiedRefs.get(agent)?.has(reference) === true;
  const hasSavedEvidence = (agent: string) =>
    mission.results.some(
      (entry) => entry.agent_id === agent && hasEvidence(agent, entry.artifact_ref)
    );
  const valid =
    event.type === "result"
      ? hasEvidence(event.agent_id, event.artifact_ref)
      : event.type === "verify"
        ? hasSavedEvidence(event.agent_id)
        : graph.nodes.length > 0 &&
          graph.nodes.every((node) => node.status === "completed" && hasSavedEvidence(node.id));
  if (!valid) throw new WorkDagConflict("STARS_RESULT_NOT_VERIFIED");
}
