/** Handoff packet for replacing a Stars agent. Contains exactly the state a
 * successor needs to continue: mission/composition versions, unfinished steps,
 * verified results, dependencies and access limits. No automatic permission
 * expansion and no model invocation. */
import type { StarsMission } from "./stars-mission.js";
import { starsReportingChain, type StarsOrgSnapshot } from "./stars-hierarchy.js";

export type StarsHandoffPacket = {
  format: "kosmora.stars-handoff.v1";
  mission_id: string;
  mission_version: number;
  composition_version: number;
  from: string;
  to: string;
  unfinished: Array<{ agent_id: string; task: string; reason: string }>;
  completed_results: Array<{
    agent_id: string;
    summary: string;
    artifact_ref: string | null;
    verification: string;
    verified_by: string | null;
  }>;
  dependencies: Record<string, string[]>;
  context_scopes: string[];
  created_at: string;
};

export function buildStarsHandoff(
  mission: StarsMission,
  org: StarsOrgSnapshot,
  from: string,
  to: string,
  createdAt: string
): StarsHandoffPacket {
  const source = mission.agents.find((agent) => agent.id === from);
  if (!source) throw Error("HANDOFF_AGENT_NOT_FOUND");
  const predecessor = org.nodes.find((node) => node.id === from);
  const chain = starsReportingChain(org, to, Date.parse(createdAt));
  const recipient = chain?.[0];
  if (
    mission.team_scope !== org.team_scope ||
    mission.stage === "cancelled" ||
    mission.stage === "completed" ||
    source.status !== "failed" ||
    mission.agents.some((member) => member.id === to) ||
    !predecessor ||
    !recipient ||
    recipient.manager_id !== predecessor.manager_id ||
    !chain?.every(
      (node) =>
        predecessor.responsibility_zones.every(
          (zone) =>
            node.responsibility_zones.includes("*") || node.responsibility_zones.includes(zone)
        ) &&
        predecessor.project_ids.every(
          (id) => !node.project_ids.length || node.project_ids.includes(id)
        )
    ) ||
    (source.role === "manager"
      ? !["chief", "submanager"].includes(recipient.role)
      : recipient.role !== source.role)
  )
    throw Error("HANDOFF_NOT_ALLOWED");
  return {
    format: "kosmora.stars-handoff.v1",
    mission_id: mission.id,
    mission_version: mission.version,
    composition_version: org.version,
    from,
    to,
    unfinished: [
      {
        agent_id: source.id,
        task: source.handoff ?? source.task,
        reason: source.role === "executor" ? "executor_failed" : "unfinished"
      }
    ],
    completed_results: mission.results
      .filter((result) => result.verification === "verified")
      .map((result) => ({
        agent_id: result.agent_id,
        // A verdict proves completion, not permission to read the underlying content.
        summary: "",
        artifact_ref: null,
        verification: result.verification,
        verified_by: mission.agents.some(
          (member) => member.id === result.verified_by && member.role !== "executor"
        )
          ? result.verified_by
          : null
      })),
    dependencies: Object.fromEntries(
      Object.entries(mission.dependencies).map(([id, deps]) => [
        id === from ? to : id,
        deps.map((dep) => (dep === from ? to : dep))
      ])
    ),
    context_scopes: [mission.team_scope],
    created_at: createdAt
  };
}
