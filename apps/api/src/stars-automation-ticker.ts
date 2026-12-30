/**
 * Cheap Stars reminders on the canonical automation scheduler. Reading a
 * mission or its Work graph never starts, resumes or reconciles a paid run.
 */
import type { StarsMission } from "@cosmora/core";
import type { StarsMissionStore, WorkDagStore } from "@cosmora/db";
import { dispatchStarsTrigger, type StarsTriggerDispatchResult } from "./stars-trigger-dispatch.js";

type Mission = StarsMission & {
  order_review_sha256?: string;
  execution?: { project_id: string; graph_id: string; manager_node_id: string };
};

function dependenciesReady(
  mission: Mission,
  ownerId: string,
  dag?: Pick<WorkDagStore, "get">
): boolean {
  if (mission.order_review_sha256) {
    // Preparing an order already sets stage=working. Binding its team still
    // doesn't start it. The Work graph owns actual worker completion statuses.
    const run = mission.execution;
    if (!run || run.project_id !== mission.team_scope) return false;
    const graph = dag?.get(run.graph_id, ownerId);
    if (
      !graph ||
      graph.project_id !== run.project_id ||
      graph.mode !== "active" ||
      graph.archived_at ||
      !graph.execution ||
      !["running", "waiting"].includes(graph.execution.status)
    )
      return false;
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
    const manager = nodes.get(run.manager_node_id);
    return (
      !!manager &&
      manager.depends_on.length === 2 &&
      manager.depends_on.every((id) => nodes.get(id)?.status === "completed") &&
      !["completed", "failed", "cancelled"].includes(manager.status)
    );
  }
  // Dependencies in a mission plan are agent ids. Only a trigger's explicit
  // wait_for refers to other missions (handled by evaluateStarsTrigger).
  const completed = new Set(
    mission.agents.filter((agent) => agent.status === "completed").map((agent) => agent.id)
  );
  return Object.values(mission.dependencies).every((ids) => ids.every((id) => completed.has(id)));
}

export function tickStarsAutomation(
  missions: StarsMissionStore,
  ownerIds: readonly string[],
  nowIso: string,
  dag?: Pick<WorkDagStore, "get">
): StarsTriggerDispatchResult[] {
  const date = nowIso.slice(0, 10);
  const results: StarsTriggerDispatchResult[] = [];
  for (const ownerId of ownerIds) {
    for (const mission of missions.list(ownerId) as unknown as Mission[]) {
      if (!["working", "verifying"].includes(mission.stage)) continue;
      const sourceId = `${mission.question ? "awaiting_owner" : "condition"}:${mission.id}:${date}`;
      const kind = mission.question ? "condition" : "event";
      // Before the daily key was normalized, the actual tick time was in the
      // marker. Honor that day's existing reminder across an upgrade/restart.
      const prefix = `[trigger:stars-trigger:${sourceId}:${kind}:${date}T`;
      if (mission.messages.some(({ text }) => text.startsWith(prefix))) continue;
      if (!dependenciesReady(mission, ownerId, dag)) continue;
      results.push(
        dispatchStarsTrigger(
          missions,
          ownerId,
          {
            source_id: sourceId,
            kind,
            project_id: null,
            mission_id: mission.id,
            at: `${date}T00:00:00.000Z`,
            ...(mission.question ? { condition: "awaiting_owner" } : {})
          },
          nowIso,
          [mission]
        )
      );
    }
  }
  return results;
}
