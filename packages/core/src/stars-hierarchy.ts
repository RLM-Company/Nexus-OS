/** Stars permanent team hierarchy — pure core model.
 * A project/business has exactly one accountable manager; multiple manager
 * levels are explicit, composition changes are versioned, and a stale version
 * cannot overwrite current state. This module is not a second scheduler. */
import { createHash } from "node:crypto";

export type StarsOrgRole = "owner" | "chief" | "submanager" | "executor" | "senior";

/** Permanent per-agent configuration. All fields are optional for backward
 *  compatibility with existing snapshots; a role never widens permissions.
 *  Model/tool/skill/source ids must refer to existing catalogs at apply time. */
export type StarsAgentConfig = {
  name?: string;
  instructions?: string;
  allowed_models?: string[];
  tools?: string[];
  skills?: string[];
  sources?: string[];
};

export type StarsOrgNode = {
  id: string;
  role: StarsOrgRole;
  manager_id: string | null;
  responsibility_zones: string[];
  project_ids: string[];
  status: "active" | "paused" | "removed";
  effective_from: string;
  /** Optional permanent configuration; persisted in the versioned snapshot. */
  agent_config?: StarsAgentConfig;
};
export type StarsOrgSnapshot = {
  team_scope: string;
  version: number;
  nodes: StarsOrgNode[];
  checksum: string;
};
/** A reporting line is valid only while every supervisor is active.
 * Both stored rosters and core snapshots use this check. */
export function starsReportingChain<
  T extends Pick<StarsOrgNode, "id" | "manager_id" | "status" | "effective_from"> & { role: string }
>(org: { nodes: T[] }, agentId: string, at = Date.now()): T[] | null {
  const members = new Map(org.nodes.map((member) => [member.id, member]));
  if (!agentId || members.size !== org.nodes.length) return null;
  const chain: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = agentId;
  while (cursor !== null) {
    const member: T | undefined = members.get(cursor);
    if (
      !member ||
      seen.has(cursor) ||
      member.status !== "active" ||
      !(Date.parse(member.effective_from) <= at) ||
      (chain.length > 0 && !["owner", "chief", "submanager"].includes(member.role))
    )
      return null;
    seen.add(cursor);
    chain.push(member);
    cursor = member.manager_id;
  }
  return ["owner", "chief"].includes(chain.at(-1)?.role ?? "") ? chain : null;
}

export class StarsOrgConflict extends Error {
  constructor(readonly code: "STALE_VERSION" | "DOUBLE_OWNER" | "INVALID_ORG" | "UNKNOWN_MANAGER") {
    super(code);
  }
}
const digest = (nodes: StarsOrgNode[]): string =>
  createHash("sha256")
    .update(
      JSON.stringify(
        [...nodes]
          .filter((node) => node.status !== "removed")
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((node) => ({
            id: node.id,
            role: node.role,
            manager_id: node.manager_id,
            ...(node.status === "paused" ? { status: node.status } : {}),
            zones: [...node.responsibility_zones].sort(),
            projects: [...node.project_ids].sort(),
            effective_from: node.effective_from,
            ...(node.agent_config
              ? {
                  config: {
                    ...(node.agent_config.name ? { name: node.agent_config.name } : {}),
                    ...(node.agent_config.instructions
                      ? { instructions: node.agent_config.instructions }
                      : {}),
                    ...(node.agent_config.allowed_models
                      ? { allowed_models: [...node.agent_config.allowed_models].sort() }
                      : {}),
                    ...(node.agent_config.tools
                      ? { tools: [...node.agent_config.tools].sort() }
                      : {}),
                    ...(node.agent_config.skills
                      ? { skills: [...node.agent_config.skills].sort() }
                      : {}),
                    ...(node.agent_config.sources
                      ? { sources: [...node.agent_config.sources].sort() }
                      : {})
                  }
                }
              : {})
          }))
      ),
      "utf8"
    )
    .digest("hex");

function validate(teamScope: string, nodes: StarsOrgNode[]): void {
  if (!teamScope || !nodes.length) throw new StarsOrgConflict("INVALID_ORG");
  const members = nodes.filter((node) => node.status !== "removed");
  const byId = new Map(members.map((node) => [node.id, node]));
  if (byId.size !== members.length || !members.length) throw new StarsOrgConflict("INVALID_ORG");
  const owners = new Map<string, string>();
  const checked = new Set<string>();
  for (const node of members) {
    const chain = new Set([node.id]);
    let managerId = node.manager_id;
    while (managerId !== null) {
      if (chain.has(managerId)) throw new StarsOrgConflict("INVALID_ORG");
      const manager = byId.get(managerId);
      if (!manager) throw new StarsOrgConflict("UNKNOWN_MANAGER");
      if (!["owner", "chief", "submanager"].includes(manager.role))
        throw new StarsOrgConflict("INVALID_ORG");
      if (checked.has(managerId)) break;
      chain.add(managerId);
      managerId = manager.manager_id;
    }
    for (const checkedId of chain) checked.add(checkedId);

    for (const project of node.project_ids) {
      // Oversight scope (owner/chief) is not direct ownership; only managers
      // assigned to a concrete project can be its single accountable owner.
      if (node.role !== "submanager") continue;
      const previous = owners.get(project);
      if (previous && previous !== node.id) throw new StarsOrgConflict("DOUBLE_OWNER");
      owners.set(project, node.id);
    }
  }
}

const CONFIG_LIMITS = {
  name: 120,
  instructions: 8000,
  list: 32,
  item: 160
} as const;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,160}$/u;

/** Agent configuration is inert data. Control characters, tool markup and
 *  oversized fields are rejected; a role or a document here never grants
 *  permissions. Unknown ids are checked by the API against real catalogs. */
export function validateStarsAgentConfig(
  config: StarsAgentConfig | undefined
): StarsAgentConfig | undefined {
  if (!config) return undefined;
  if (
    config.name !== undefined &&
    (typeof config.name !== "string" ||
      !config.name.trim() ||
      config.name.length > CONFIG_LIMITS.name)
  )
    throw new StarsOrgConflict("INVALID_ORG");
  if (
    config.instructions !== undefined &&
    (typeof config.instructions !== "string" ||
      config.instructions.length > CONFIG_LIMITS.instructions ||
      // eslint-disable-next-line no-control-regex -- reject control characters in agent instructions
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(config.instructions))
  )
    throw new StarsOrgConflict("INVALID_ORG");
  for (const key of ["allowed_models", "tools", "skills", "sources"] as const) {
    const list = config[key];
    if (list === undefined) continue;
    if (
      !Array.isArray(list) ||
      list.length > CONFIG_LIMITS.list ||
      new Set(list).size !== list.length
    )
      throw new StarsOrgConflict("INVALID_ORG");
    for (const item of list)
      if (typeof item !== "string" || !SAFE_ID.test(item) || item.length > CONFIG_LIMITS.item)
        throw new StarsOrgConflict("INVALID_ORG");
  }
  return config;
}

/** Build the first immutable snapshot. Manager ids must exist when referenced. */
export function createStarsOrg(teamScope: string, nodes: StarsOrgNode[]): StarsOrgSnapshot {
  for (const node of nodes) validateStarsAgentConfig(node.agent_config);
  validate(teamScope, nodes);
  return { team_scope: teamScope, version: 1, nodes, checksum: digest(nodes) };
}

/** Change the roster only from the exact current version. Removing an agent
 * keeps the old node as history, so prior missions still resolve their author. */
export function changeStarsOrg(
  current: StarsOrgSnapshot,
  expectedVersion: number,
  changes: Array<{ op: "add" | "update" | "remove"; node: StarsOrgNode }>
): StarsOrgSnapshot {
  if (current.version !== expectedVersion) throw new StarsOrgConflict("STALE_VERSION");
  for (const change of changes)
    if (change.op !== "remove") validateStarsAgentConfig(change.node.agent_config);
  const byId = new Map(current.nodes.map((node) => [node.id, node]));
  for (const change of changes) {
    if (change.op === "remove") {
      const existing = byId.get(change.node.id);
      if (!existing) throw new StarsOrgConflict("INVALID_ORG");
      byId.set(change.node.id, { ...existing, status: "removed" });
      continue;
    }
    const previous = byId.get(change.node.id);
    if (
      (change.op === "add" && previous) ||
      (change.op === "update" && (!previous || previous.status === "removed"))
    )
      throw new StarsOrgConflict("INVALID_ORG");
    byId.set(change.node.id, change.node);
  }
  const nodes = [...byId.values()];
  validate(current.team_scope, nodes);
  return {
    team_scope: current.team_scope,
    version: current.version + 1,
    nodes,
    checksum: digest(nodes)
  };
}

/** The single accountable manager for a project in a given snapshot. */
export function accountableManager(
  snapshot: StarsOrgSnapshot,
  projectId: string
): StarsOrgNode | null {
  const candidates = snapshot.nodes.filter(
    (node) =>
      node.status === "active" &&
      node.project_ids.includes(projectId) &&
      ["submanager"].includes(node.role)
  );
  return candidates.length === 1 ? candidates[0]! : null;
}

/** Resolve an executor through the active reporting chain. Intermediate
 * managers may only delegate their declared zone and project scope. */
export function resolveAssignee(
  snapshot: StarsOrgSnapshot,
  managerId: string,
  zone: string,
  projectId?: string
): StarsOrgNode | null {
  const active = new Map(
    snapshot.nodes.filter((node) => node.status === "active").map((node) => [node.id, node])
  );
  const manager = active.get(managerId);
  const permits = (node: StarsOrgNode): boolean =>
    node.responsibility_zones.some((entry) => entry === zone || entry === "*") &&
    (projectId === undefined ||
      node.project_ids.length === 0 ||
      node.project_ids.includes(projectId));
  if (!manager || !["owner", "chief", "submanager"].includes(manager.role)) return null;
  // The requesting manager and every superior must still be active and in scope.
  const chain = new Set<string>();
  let supervisor: StarsOrgNode | undefined = manager;
  while (supervisor) {
    if (chain.has(supervisor.id) || !permits(supervisor)) return null;
    chain.add(supervisor.id);
    if (supervisor.manager_id === null) break;
    supervisor = active.get(supervisor.manager_id);
    if (!supervisor) return null;
  }
  const reportsToManager = (executor: StarsOrgNode): boolean => {
    const visited = new Set([executor.id]);
    let parentId = executor.manager_id;
    while (parentId !== null) {
      if (parentId === managerId) return true;
      const parent = active.get(parentId);
      if (
        visited.has(parentId) ||
        !parent ||
        !["chief", "submanager"].includes(parent.role) ||
        !parent.responsibility_zones.some((entry) => entry === zone || entry === "*") ||
        (projectId !== undefined &&
          parent.project_ids.length > 0 &&
          !parent.project_ids.includes(projectId))
      )
        return false;
      visited.add(parentId);
      parentId = parent.manager_id;
    }
    return false;
  };
  const matches = [...active.values()].filter(
    (node) =>
      node.role === "executor" &&
      node.responsibility_zones.includes(zone) &&
      permits(node) &&
      reportsToManager(node)
  );
  return matches.length === 1 ? matches[0]! : null;
}
