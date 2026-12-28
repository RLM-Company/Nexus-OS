/** Delegation from a Stars mission into the existing WorkDAG.
 * Pure translation only: every emitted node keeps the mission's author,
 * responsible agent, input versions and acceptance criteria in its goal text,
 * and dependencies are preserved. No second scheduler or status mirror. */
import type { StarsOrgSnapshot } from "./stars-hierarchy.js";
import type { StarsMission } from "./stars-mission.js";
import { accountableManager, resolveAssignee } from "./stars-hierarchy.js";

export type DelegatedNode = {
  id: string;
  title: string;
  goal: string;
  depends_on: string[];
  requires_critic: boolean;
};
export type DelegationPlan = {
  project_id: string;
  composition_version: number;
  mission_version: number;
  nodes: DelegatedNode[];
  skipped: Array<{ agent_id: string; reason: string }>;
};

const briefLine = (mission: StarsMission): string => {
  if (!mission.brief) return "";
  return [
    `Автор: ${mission.brief.author}`,
    `Ответственный: ${mission.brief.responsible}`,
    `Входные версии: ${mission.brief.input_versions.join(", ") || "нет"}`,
    `Критерии: ${mission.brief.criteria.join("; ") || "нет"}`,
    `Приёмка: ${mission.brief.acceptance_rules.join("; ") || "нет"}`
  ].join("\n");
};

/** Build one WorkDAG plan for a project. An executor is chosen only through
 * the accountable manager and a declared responsibility zone; if either is
 * ambiguous the agent is skipped with a visible reason. */
export function delegateMission(
  mission: StarsMission,
  org: StarsOrgSnapshot,
  projectId: string,
  zoneByAgent: Record<string, string>
): DelegationPlan {
  const manager = mission.team_scope === org.team_scope ? accountableManager(org, projectId) : null;
  const nodes: DelegatedNode[] = [];
  const skipped: DelegationPlan["skipped"] = [];
  const prefix = briefLine(mission);
  for (const member of mission.agents) {
    // A previous roster may still resolve a replaced executor by its old zone.
    if (member.role !== "executor" || !["assigned", "working"].includes(member.status)) continue;
    const zone = zoneByAgent[member.id];
    const assignee = manager && zone ? resolveAssignee(org, manager.id, zone, projectId) : null;
    if (!assignee || assignee.id !== member.id) {
      skipped.push({
        agent_id: member.id,
        reason: manager
          ? "Нет однозначного исполнителя в зоне ответственности."
          : "Нет одного ответственного менеджера проекта."
      });
      continue;
    }
    const depends = mission.dependencies[member.id] ?? [];
    if (depends.some((dep) => !mission.agents.some((agent) => agent.id === dep))) {
      skipped.push({ agent_id: member.id, reason: "Неизвестная зависимость в поручении." });
      continue;
    }
    // Approved permanent agent instructions reach the actual Work DAG input.
    // This is how a saved profile parameter affects execution rather than only
    // being persisted. The slice keeps the bounded WorkDagNodeInput goal valid.
    const baseParts = [prefix, `Задача: ${member.task}`, `Зона: ${zone}`].filter(Boolean);
    const approved = assignee.agent_config?.instructions?.trim();
    const marker = "\nИнструкции агента: ";
    // The goal is a bounded WorkDagNodeInput (4000). Truncate the base first,
    // then fill the remainder with approved instructions: never exceed the
    // limit and never emit an empty or dangling instruction marker.
    const room = approved ? 4000 - marker.length : 4000;
    const base = baseParts.join("\n").slice(0, Math.max(1, room));
    const instructions = approved
      ? approved.slice(0, Math.max(0, 4000 - base.length - marker.length))
      : "";
    nodes.push({
      id: member.id,
      title: member.task,
      goal: instructions ? `${base}${marker}${instructions}` : base,
      depends_on: [...depends],
      requires_critic: false
    });
  }
  // A skipped or non-executor prerequisite must not leave a dangling edge.
  // Resolve transitively, then exclude dependency cycles without inventing work.
  const ready = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes) {
      if (!ready.has(node.id) && node.depends_on.every((dep) => ready.has(dep))) {
        ready.add(node.id);
        changed = true;
      }
    }
  }
  for (const node of nodes) {
    if (!ready.has(node.id))
      skipped.push({
        agent_id: node.id,
        reason: "Недоступная или циклическая зависимость в поручении."
      });
  }
  return {
    project_id: projectId,
    composition_version: org.version,
    mission_version: mission.version,
    nodes: nodes.filter((node) => ready.has(node.id)),
    skipped
  };
}
