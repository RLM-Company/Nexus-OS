import type { AgentInstanceStore, AgentTeamRunStore, StoredStarsOrg } from "@cosmora/db";
import { starsReportingChain } from "@cosmora/core";

export function starsAuthorityChain(
  org: StoredStarsOrg,
  projectId: string,
  agentId: string,
  at = Date.now()
) {
  const chain = starsReportingChain(org, agentId, at);
  if (
    !projectId ||
    !chain ||
    chain.some((member) => member.project_ids.length && !member.project_ids.includes(projectId))
  )
    return null;
  const managers = org.nodes.filter(
    (m) => m.role === "submanager" && m.status === "active" && m.project_ids.includes(projectId)
  );
  if (managers.length !== 1 || !chain.includes(managers[0]!)) return null;
  return chain;
}

type Member = StoredStarsOrg["nodes"][number];
type ProposedMember = Omit<Member, "status"> & { status?: Member["status"] };

export function starsManagerMayEdit(
  org: StoredStarsOrg,
  actor: string,
  changes: { op: "add" | "update" | "remove"; node: ProposedMember }[]
) {
  const chain = starsReportingChain(org, actor);
  const manager = chain?.[0];
  if (!chain || !manager || !["chief", "submanager"].includes(manager.role)) return false;
  const within = (node: ProposedMember, parent: Member) =>
    node.responsibility_zones.every(
      (zone) =>
        parent.responsibility_zones.includes("*") || parent.responsibility_zones.includes(zone)
    ) &&
    node.project_ids.every((id) => !parent.project_ids.length || parent.project_ids.includes(id));
  const affected = new Set<string>();
  for (const { op, node } of changes) {
    if (affected.has(node.id)) return false;
    affected.add(node.id);
    const old = org.nodes.find((m) => m.id === node.id);
    if (
      op === "add"
        ? !!old
        : !old ||
          old.manager_id !== actor ||
          old.status === "removed" ||
          !chain.every((parent) => within(old, parent))
    )
      return false;
    if (op === "remove") continue;
    if (
      node.manager_id !== actor ||
      !chain.every((parent) => within(node, parent)) ||
      node.role === "owner" ||
      node.role === "chief" ||
      (old && old.role !== node.role)
    )
      return false;
    if (
      old &&
      ((old.status === "paused" && node.status !== "paused") ||
        Date.parse(node.effective_from) < Date.parse(old.effective_from) ||
        !within(node, old) ||
        (old.project_ids.length && !node.project_ids.length))
    )
      return false;
    for (const key of ["tools", "sources", "allowed_models", "skills"] as const) {
      const ids = node.agent_config?.[key];
      const prior = old?.agent_config?.[key];
      if (prior && (!ids || ids.some((id) => !prior.includes(id)))) return false;
      if (
        ids &&
        chain.some((parent) => {
          const allowed = parent.agent_config?.[key];
          return allowed && ids.some((id) => !allowed.includes(id));
        })
      )
        return false;
    }
  }
  return true;
}

export type StarsTeamStores = {
  agentTeamRunStore?: AgentTeamRunStore;
  agentInstanceStore?: AgentInstanceStore;
};

export type StarsTeamBinding = {
  graph_id: string;
  project_id: string;
  composition_id?: string;
  manager_node_id?: string;
};

/** A mission's template IDs are not the runtime IDs. Resolve only the current
 * parts for this graph and check each immutable blueprint, including the manager. */
export function starsActiveInstances(
  stores: StarsTeamStores,
  owner: string,
  run: StarsTeamBinding,
  nodeId: string,
  now = Date.now()
) {
  const { agentTeamRunStore: teams, agentInstanceStore: instances } = stores;
  if (!teams || !instances || !run.composition_id || !run.manager_node_id || !nodeId) return null;
  const identity = { owner_id: owner, actor_id: owner };
  const { parts } = teams.parts(identity, run.project_id, run.composition_id, run.graph_id);
  const chain = [];
  for (const id of new Set([nodeId, run.manager_node_id])) {
    const matches = parts.filter((p) => p.node_id === id);
    const part = matches[0];
    if (matches.length !== 1 || !part || !["active", "completed"].includes(part.status))
      return null;
    const instance = instances.getInstance(identity, run.project_id, part.instance_id);
    if (
      !instance ||
      instance.instance_id !== part.instance_id ||
      instance.parent_instance_id !== null ||
      instance.closed_at !== null ||
      !["proposed", "active", "completed"].includes(instance.status)
    )
      return null;
    const bp = instance.blueprint;
    if (
      bp.owner_id !== owner ||
      bp.project_id !== run.project_id ||
      bp.grant.project_id !== run.project_id ||
      !(Date.parse(bp.grant.valid_until) > now)
    )
      return null;
    chain.push(instance);
  }
  return chain;
}
