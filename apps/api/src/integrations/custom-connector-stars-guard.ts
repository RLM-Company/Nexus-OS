import { createHash } from "node:crypto";
import { organizationAssignments } from "@cosmora/core";
import { connectorToolId } from "@cosmora/tool-runtime";
import {
  starsActiveInstances,
  starsAuthorityChain,
  type StarsTeamStores
} from "../stars-authority.js";
import type { AgentGrant, ManagerWork, WorkDag, WorkDagNode } from "@cosmora/contracts";
import type { ManagerWorkStore, StarsMissionStore, StarsOrgStore } from "@cosmora/db";
import type { CustomScope } from "./custom-connector-store.js";

export type StarsConnectorAction = { connector: string; operation: string; method: string };
export type StarsToolGuard = (
  scope: CustomScope,
  subjectId: string,
  action: StarsConnectorAction
) => boolean;

export function starsGrantAllows(grant: AgentGrant, action: StarsConnectorAction) {
  // Generic HTTP plans have no independent proof of a restricted object or data segment.
  return (
    grant.budget.operations > 0 &&
    grant.object_ids.length === 0 &&
    grant.data_scope_ids.length === 0 &&
    grant.tool_ids.includes(connectorToolId(action.connector, action.operation)) &&
    grant.capability_ids.includes("integration.private.use") &&
    (action.method === "GET" || grant.capability_ids.includes("external.communicate"))
  );
}

type Stores = StarsTeamStores & {
  managerWorkStore?: ManagerWorkStore;
  starsMissionStore?: StarsMissionStore;
  starsOrgStore?: StarsOrgStore;
};

function currentOrganizationTask(
  works: ManagerWorkStore,
  graph: WorkDag,
  node: WorkDagNode,
  binding: NonNullable<ManagerWork["dag_binding"]>
) {
  const stage = graph.organization_stage;
  if (!stage || !binding.organization_dispatch || !binding.task_only) return false;
  const original = stage.assignments.find((a) => a.node_id === node.id);
  const assigned = binding.organization_reassignment ?? original;
  if (!original || !assigned) return false;
  if (
    graph.organization_parallel &&
    !["running", "completed"].includes(graph.organization_parallel.status)
  )
    return false;
  // Read the current plan and organization at the exact versions pinned by the
  // graph. A finished parallel batch no longer has a running worker grant.
  return works.withOrganizationPlan(graph, (plan, org) => {
    const position = org.configuration.assignments.find((a) => a.id === assigned.assignment_id);
    const participant = org.configuration.participants.find(
      (p) => p.id === assigned.participant_id
    );
    const authority = organizationAssignments(org.team_scope, org.configuration).find(
      (a) => a.assignment_id === assigned.assignment_id
    );
    return (
      plan.organization_version === org.version &&
      plan.input.nodes.some(
        (n) => n.id === node.id && n.assignment_id === original.assignment_id
      ) &&
      !plan.reports.some((report) => report.node_id === node.id && report.action === "cancel") &&
      participant?.kind === "agent" &&
      position?.participant_id === participant.id &&
      authority?.available_for_future_execution === true &&
      authority.effective_autonomy_ceiling === assigned.effective_autonomy_ceiling &&
      Number(authority.effective_autonomy_ceiling.slice(1)) >= 2
    );
  });
}

function currentMission(
  stores: Stores,
  graph: WorkDag,
  node: WorkDagNode,
  action: StarsConnectorAction
) {
  const missions = stores.starsMissionStore;
  if (!missions || graph.nodes.some((step) => step.status === "cancelled")) return false;
  const delegation = /^stars-delegation:(.+):(\d+):(\d+)$/u.exec(graph.client_request_id);
  const mission = delegation
    ? missions.get(delegation[1]!, graph.owner_id)
    : missions
        .list(graph.owner_id, graph.project_id)
        .find(
          (m) =>
            "stars:" + createHash("sha256").update(m.id).digest("hex") === graph.client_request_id
        );
  if (!mission || !["working", "verifying", "completed"].includes(String(mission.stage)))
    return false;
  const run = (delegation ? mission.delegation : mission.execution) as
    | {
        project_id: string;
        graph_id: string;
        mission_version?: number;
        composition_version?: number;
      }
    | undefined;
  if (run?.project_id !== graph.project_id || run.graph_id !== graph.id) return false;
  if (!delegation) {
    if (mission.team_scope !== graph.project_id) return false;
    const members = starsActiveInstances(stores, graph.owner_id, run, node.id);
    return !!members && members.every((member) => starsGrantAllows(member.blueprint.grant, action));
  }
  const org = stores.starsOrgStore?.current(mission.team_scope, graph.owner_id);
  const chain = org && starsAuthorityChain(org, graph.project_id, node.id);
  const tool = connectorToolId(action.connector, action.operation);
  return (
    run.mission_version === Number(delegation[2]) &&
    run.composition_version === Number(delegation[3]) &&
    org?.version === run.composition_version &&
    chain?.[0]?.role === "executor" &&
    chain.every(
      (member) =>
        member.agent_config?.tools === undefined || member.agent_config.tools.includes(tool)
    ) &&
    Array.isArray(mission.agents) &&
    mission.agents.some(
      (agent: { id: string; role: string; status: string; task: string }) =>
        agent.id === node.id &&
        agent.role === "executor" &&
        agent.task === node.title &&
        ["assigned", "working", "completed"].includes(agent.status)
    )
  );
}

// Proposals are saved at draft time. Re-read all authority at preview and
// transport boundaries, including after an owner has approved an earlier view.
function authorized(
  stores: Stores,
  { ownerId, projectId }: CustomScope,
  subjectId: string,
  action: StarsConnectorAction,
  digest?: string
): boolean {
  try {
    if (!action?.operation || !action.connector || !action.method) return false;
    const works = stores.managerWorkStore;
    const work = works?.get(subjectId, ownerId);
    const binding = work?.dag_binding;
    const graph = binding && works?.dag.get(binding.graph_id, ownerId);
    const node = graph?.nodes.find((candidate) => candidate.id === binding?.node_id);
    const latest = node?.attempts.at(-1);
    if (
      !works ||
      !works.ownerWritable(ownerId) ||
      works.dag.projectMode(projectId, ownerId) !== "active" ||
      !work ||
      work.id !== subjectId ||
      work.owner_id !== ownerId ||
      work.actor_id !== ownerId ||
      work.project_id !== projectId ||
      (digest === undefined
        ? work.status !== "running" || !["draft", "review"].includes(work.stage)
        : !digest ||
          work.status !== "completed" ||
          work.stage !== "done" ||
          work.review?.verdict !== "PASS" ||
          !work.reviewed_proposal_hashes?.includes(digest)) ||
      !binding?.bound ||
      !graph ||
      graph.id !== binding.graph_id ||
      graph.owner_id !== ownerId ||
      graph.actor_id !== ownerId ||
      graph.project_id !== projectId ||
      graph.archived_at ||
      graph.mode !== "active" ||
      (graph.execution && ["paused", "stopped", "failed"].includes(graph.execution.status)) ||
      !node ||
      (digest === undefined
        ? ["completed", "failed", "cancelled"].includes(node.status)
        : node.status !== "completed" || node.result?.review?.verdict !== "PASS") ||
      node.goal !== work.request.goal ||
      latest?.work_id !== subjectId ||
      latest.number !== binding.attempt ||
      JSON.stringify(latest.organization_reassignment) !==
        JSON.stringify(binding.organization_reassignment) ||
      !works.starsInputsAllowed(projectId, ownerId, binding.stars_input_grants) ||
      !works.starsInputsAllowed(projectId, ownerId, node.stars_input_grants) ||
      !(graph.organization_stage || binding.organization_dispatch
        ? currentOrganizationTask(works, graph, node, binding)
        : currentMission(stores, graph, node, action))
    )
      return false;
    return true;
  } catch {
    // A missing binding or unavailable version is never a grant.
    return false;
  }
}

export function createStarsToolGuard(stores: Stores): StarsToolGuard {
  return (scope, subject, action) => authorized(stores, scope, subject, action);
}

export function createStarsProposalGuard(stores: Stores) {
  return (
    scope: CustomScope,
    subjectId: string,
    digest: string,
    action: StarsConnectorAction
  ): void => {
    if (!digest || !authorized(stores, scope, subjectId, action, digest))
      throw Error("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
  };
}
