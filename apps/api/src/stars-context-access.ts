import { createHash } from "node:crypto";
import type { MissionAgent } from "@cosmora/core";
import type { ManagerWorkStore, StarsMissionStore, StarsOrgStore } from "@cosmora/db";
import {
  starsActiveInstances,
  starsAuthorityChain,
  type StarsTeamBinding,
  type StarsTeamStores
} from "./stars-authority.js";

type Stores = StarsTeamStores & {
  managerWorkStore?: ManagerWorkStore;
  starsMissionStore?: StarsMissionStore;
  starsOrgStore?: StarsOrgStore;
};

type Delegation = StarsTeamBinding & { mission_version: number; composition_version: number };

/** The URL can select an existing assignment. It cannot grant membership or
 * substitute the id of a planning agent for a bound runtime part. */
export function resolveStarsContext(
  stores: Stores,
  owner: string,
  missionId: string,
  requested?: string
) {
  const stored = stores.starsMissionStore?.get(missionId, owner);
  const works = stores.managerWorkStore;
  if (
    !stored ||
    !works ||
    !works.ownerWritable(owner) ||
    !["working", "verifying", "completed"].includes(String(stored.stage))
  )
    return null;
  const delegation = stored.delegation as Delegation | undefined;
  const execution = stored.execution as StarsTeamBinding | undefined;
  if (execution && delegation) return null;
  const binding = delegation ?? execution;
  const project = binding?.project_id ?? stored.team_scope;
  if (
    !project ||
    works.dag.projectMode(project, owner) !== "active" ||
    (!delegation && project !== stored.team_scope)
  )
    return null;
  const base = { business_id: stored.team_scope, project_id: project };
  const graph = binding && works.dag.get(binding.graph_id, owner);
  if (
    binding &&
    (!graph ||
      graph.actor_id !== owner ||
      graph.owner_id !== owner ||
      graph.project_id !== project ||
      graph.mode !== "active" ||
      graph.archived_at ||
      (graph.execution && ["paused", "stopped", "failed"].includes(graph.execution.status)))
  )
    return null;
  const eligible = (id: string) =>
    graph?.nodes.some(
      (node) =>
        node.id === id &&
        !["cancelled", "failed"].includes(node.status) &&
        works.starsInputsAllowed(project, owner, node.stars_input_grants)
    );
  if (execution) {
    if (
      graph?.client_request_id !==
      "stars:" + createHash("sha256").update(stored.id).digest("hex")
    )
      return null;
    const nodeId = requested ?? execution.manager_node_id;
    if (!nodeId || !eligible(nodeId)) return null;
    const chain = starsActiveInstances(stores, owner, execution, nodeId);
    if (!chain) return null;
    // Each participant and the manager must explicitly allow the source.
    const lists = chain.map(({ blueprint }) =>
      blueprint.memory_scope.read_mode === "project_segments"
        ? blueprint.memory_scope.source_ids
        : []
    );
    return { ...base, agent_id: nodeId, sourceLists: lists };
  }

  const agents = stored.agents as MissionAgent[] | undefined;
  const member = agents?.find(
    (agent) =>
      (requested === undefined || agent.id === requested) &&
      ["assigned", "working", "completed"].includes(agent.status) &&
      agent.context_scopes.includes(stored.team_scope) &&
      (!delegation || (agent.role === "executor" && eligible(agent.id)))
  );
  if (!member) return null;
  // A plan may use project memory only within its explicit team scope.
  // If a permanent roster exists, planning must respect that roster too.
  const org = stores.starsOrgStore?.current(stored.team_scope, owner);
  if (!delegation && !org) return { ...base, agent_id: member.id };
  if (
    delegation &&
    graph?.client_request_id !==
      [
        "stars-delegation",
        stored.id,
        delegation.mission_version,
        delegation.composition_version
      ].join(":")
  )
    return null;
  if (!org || (delegation && org.version !== delegation.composition_version)) return null;
  const chain = starsAuthorityChain(org, project, member.id);
  if (member.role !== "executor" || chain?.[0]?.role !== "executor") return null;
  const lists = chain.flatMap((node) =>
    node.agent_config?.sources === undefined ? [] : [node.agent_config.sources]
  );
  return { ...base, agent_id: member.id, sourceLists: lists };
}
