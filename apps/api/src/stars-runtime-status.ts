import { correctionOutcome } from "./work-correction.js";
import type { WorkDag } from "@cosmora/contracts";
import type { StoredStarsOrg } from "@cosmora/db";

type GraphBinding = { graph_id: string; project_id: string; composition_version?: number };
type TeamPart = { node_id: string; instance_id: string };

export function starsRuntimeStatus(
  binding: GraphBinding,
  graph: WorkDag | null | undefined,
  org: StoredStarsOrg | null,
  assignment?: { manager_node_id: string; parts: readonly TeamPart[] }
) {
  const base = { graph_id: binding.graph_id, project_id: binding.project_id };
  if (!graph)
    return {
      ...base,
      version: null,
      status: "blocked" as const,
      reason: "STARS_WORK_PLAN_UNAVAILABLE",
      next_action: "check_work_plan" as const,
      nodes: []
    };

  const completed =
    graph.nodes.length > 0 && graph.nodes.every((node) => node.status === "completed");
  const cancelled =
    graph.mode === "cancelled" ||
    (graph.nodes.some((node) => node.status === "cancelled") &&
      graph.nodes.every((node) => ["completed", "failed", "cancelled"].includes(node.status)));
  const status = completed
    ? "completed"
    : cancelled
      ? "cancelled"
      : graph.mode === "paused"
        ? "paused"
        : (graph.execution?.status ?? "awaiting_owner_run");
  const activeBlock = graph.nodes.find((node) => node.status === "blocked" && node.attempts.length);
  const reason = graph.execution?.reason ?? activeBlock?.blocked_reason ?? null;
  const nextAction =
    status === "awaiting_owner_run"
      ? "confirm_start"
      : status === "completed"
        ? "open_results"
        : status === "paused" || status === "waiting" || status === "failed" || status === "stopped"
          ? "check_work_plan"
          : null;
  const members = new Map(org?.nodes.map((node) => [node.id, node]));
  const instances = new Map(assignment?.parts.map((part) => [part.node_id, part.instance_id]));
  return {
    ...base,
    version: graph.version,
    ...(completed && (graph.archived_at || graph.mode !== "active")
      ? { result_blocker: graph.archived_at ? "archived" : graph.mode }
      : {}),
    ...(binding.composition_version !== undefined
      ? { composition_version: binding.composition_version }
      : {}),
    status,
    reason,
    next_action: nextAction,
    nodes: graph.nodes.map((node) => {
      const member = members.get(node.id);
      const instance = instances.get(node.id);
      const manager = assignment?.manager_node_id;
      const attempt = node.attempts.at(-1);
      const correction = correctionOutcome(node);
      return {
        id: node.id,
        title: node.title,
        status: node.status,
        reason: node.blocked_reason,
        depends_on: node.depends_on,
        requires_critic: node.requires_critic === true,
        assignee: member
          ? {
              agent_id: member.id,
              role: member.role,
              manager_id: member.manager_id,
              instance_id: null
            }
          : instance
            ? {
                agent_id: null,
                role: node.id === manager ? "manager" : "executor",
                manager_id:
                  manager && manager !== node.id ? (instances.get(manager) ?? null) : null,
                instance_id: instance
              }
            : null,
        attempt: attempt
          ? {
              number: attempt.number,
              work_id: attempt.work_id,
              source_artifact_ids: attempt.source_artifact_ids,
              ...(attempt.repair ? { repair: attempt.repair } : {})
            }
          : null,
        ...(correction ? { correction } : {}),
        review: node.result?.review ?? null,
        sources: node.result?.sources ?? [],
        files: node.artifacts
          .filter((file) => file.published)
          .map((file) => ({
            id: file.id,
            name: file.name,
            version: file.version,
            sha256: file.sha256,
            bytes: file.bytes,
            download_url: `/api/v1/projects/${encodeURIComponent(graph.project_id)}/work-artifacts/${encodeURIComponent(file.id)}/download`
          }))
      };
    })
  };
}
