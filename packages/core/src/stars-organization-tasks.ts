import {
  validateWorkDag,
  type OrganizationTaskPlanInput,
  type OrganizationTaskPlan,
  type OrganizationTaskPlanView,
  type OrganizationTaskUpdate,
  type OrganizationTaskTransfer,
  type OrganizationTaskRebase,
  type StarsOrganization,
  type WorkDag,
  type WorkDagCreate
} from "@cosmora/contracts";
import { organizationAssignments, StarsOrganizationValidationError } from "./stars-organization.js";

const invalid = (): never => {
  throw new StarsOrganizationValidationError();
};

export function organizationWorkDagPreview(input: OrganizationTaskPlanInput): WorkDagCreate {
  // Explicit projection: no organization authority or assignment masquerades
  // as a Work DAG execution grant or project membership.
  const nodes = input.nodes.map(({ assignment_id, ...node }) => {
    void assignment_id;
    return node;
  });
  try {
    validateWorkDag(nodes);
  } catch {
    return invalid();
  }
  return { client_request_id: input.client_request_id, title: input.title, nodes };
}

export function validateOrganizationTaskPlan(
  org: StarsOrganization,
  input: OrganizationTaskPlanInput
): void {
  if (input.expected_version !== org.version || !input.title.trim()) invalid();
  organizationWorkDagPreview(input);
  const available = new Set(
    organizationAssignments(org.team_scope, org.configuration)
      .filter((a) => a.available_for_future_execution)
      .map((a) => a.assignment_id)
  );
  if (input.nodes.some((n) => !available.has(n.assignment_id) || !n.goal.trim() || !n.title.trim()))
    invalid();
}

/** New tasks may be proposed only for active direct subordinate executors. */
export function organizationCreationCandidates(
  org: StarsOrganization,
  graph: WorkDag,
  nodeId: string
) {
  const stage = graph.organization_stage;
  const source = stage?.assignments.find((a) => a.node_id === nodeId);
  const position = org.configuration.assignments.find((a) => a.id === source?.assignment_id);
  const effective = new Map(
    organizationAssignments(org.team_scope, org.configuration).map((a) => [a.assignment_id, a])
  );
  const authority = effective.get(position?.id ?? "");
  if (
    !stage ||
    stage.team_scope !== org.team_scope ||
    stage.organization_version !== org.version ||
    !position ||
    !source ||
    !authority?.available_for_future_execution ||
    !["chief", "manager"].includes(position.role) ||
    Number(authority.effective_autonomy_ceiling.slice(1)) < 3
  )
    return [];
  return org.configuration.assignments.flatMap((a) => {
    const person = org.configuration.participants.find((p) => p.id === a.participant_id);
    const permission = effective.get(a.id);
    if (
      a.manager_assignment_id !== position.id ||
      a.role !== "executor" ||
      a.participant_id === position.participant_id ||
      person?.kind !== "agent" ||
      !permission?.available_for_future_execution ||
      Number(permission.effective_autonomy_ceiling.slice(1)) < 2
    )
      return [];
    return [{ assignment_id: a.id, title: a.title, name: person.name }];
  });
}

/** A manager may select only already assigned independent tasks of active
 * subordinate agents. The roster and task definitions remain immutable. */
export function organizationDelegationCandidates(
  org: StarsOrganization,
  graph: WorkDag,
  managerNodeId: string
) {
  const stage = graph.organization_stage;
  if (!stage || stage.team_scope !== org.team_scope || stage.organization_version !== org.version)
    return [];
  const source = stage.assignments.find((a) => a.node_id === managerNodeId);
  const positions = new Map(org.configuration.assignments.map((a) => [a.id, a]));
  const people = new Map(org.configuration.participants.map((p) => [p.id, p]));
  const effective = new Map(
    organizationAssignments(org.team_scope, org.configuration).map((a) => [a.assignment_id, a])
  );
  const manager = positions.get(source?.assignment_id ?? "");
  const authority = effective.get(manager?.id ?? "");
  if (
    !manager ||
    !source ||
    !authority?.available_for_future_execution ||
    !["chief", "manager"].includes(manager.role) ||
    people.get(manager.participant_id)?.kind !== "agent" ||
    Number(authority.effective_autonomy_ceiling.slice(1)) < 3
  )
    return [];
  return graph.nodes.flatMap((node) => {
    const target = stage.assignments.find((a) => a.node_id === node.id);
    const position = positions.get(target?.assignment_id ?? "");
    const permission = effective.get(position?.id ?? "");
    if (
      !target ||
      !position ||
      !permission?.available_for_future_execution ||
      position.id === manager.id ||
      people.get(position.participant_id)?.kind !== "agent" ||
      Number(permission.effective_autonomy_ceiling.slice(1)) < 2 ||
      node.depends_on.length ||
      node.organization_wait ||
      node.status === "cancelled"
    )
      return [];
    let cursor = position.manager_assignment_id;
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor)) {
      if (cursor === manager.id)
        return [
          {
            node_id: node.id,
            assignment_id: position.id,
            title: node.title,
            goal: node.goal,
            effective_autonomy_ceiling: permission.effective_autonomy_ceiling
          }
        ];
      visited.add(cursor);
      cursor = positions.get(cursor)?.manager_assignment_id ?? null;
    }
    return [];
  });
}

/** Conservative fallback: same active supervisor and department, different
 * agent, no increase in effective authority. Never mutates the roster. */
export function organizationReassignmentCandidates(
  org: StarsOrganization,
  graph: WorkDag,
  nodeId: string
) {
  const stage = graph.organization_stage;
  const source = stage?.assignments.find((a) => a.node_id === nodeId);
  const position = org.configuration.assignments.find((a) => a.id === source?.assignment_id);
  if (
    !stage ||
    stage.team_scope !== org.team_scope ||
    stage.organization_version !== org.version ||
    !source ||
    !position ||
    position.role !== "executor" ||
    !position.manager_assignment_id
  )
    return [];
  const effective = new Map(
    organizationAssignments(org.team_scope, org.configuration).map((a) => [a.assignment_id, a])
  );
  return org.configuration.assignments.flatMap((candidate) => {
    const participant = org.configuration.participants.find(
      (p) => p.id === candidate.participant_id
    );
    const permission = effective.get(candidate.id);
    if (
      candidate.id === position.id ||
      candidate.participant_id === position.participant_id ||
      candidate.department_id !== position.department_id ||
      candidate.manager_assignment_id !== position.manager_assignment_id ||
      candidate.role !== "executor" ||
      participant?.kind !== "agent" ||
      !permission?.available_for_future_execution ||
      Number(permission.effective_autonomy_ceiling.slice(1)) < 2 ||
      Number(permission.effective_autonomy_ceiling.slice(1)) >
        Number(source.effective_autonomy_ceiling.slice(1))
    )
      return [];
    return [
      {
        assignment_id: candidate.id,
        participant_id: participant.id,
        effective_autonomy_ceiling: permission.effective_autonomy_ceiling,
        name: participant.name,
        title: candidate.title
      }
    ];
  });
}

/** Manual review state only. The existing Work DAG remains the sole execution engine. */
export function organizationTaskPlanView(
  plan: OrganizationTaskPlan,
  org: StarsOrganization
): OrganizationTaskPlanView {
  if (plan.team_scope !== org.team_scope) return invalid();
  const assignments = new Map(
    organizationAssignments(org.team_scope, org.configuration).map((a) => [a.assignment_id, a])
  );
  const roster = new Map(org.configuration.assignments.map((a) => [a.id, a]));
  const participants = new Map(org.configuration.participants.map((p) => [p.id, p]));
  const reports = new Map(plan.reports.map((r) => [r.node_id, r]));
  const nodes: OrganizationTaskPlanView["nodes"] = plan.input.nodes.map((node) => {
    const report = reports.get(node.id);
    let status: OrganizationTaskPlanView["nodes"][number]["status"] = "ready_for_review";
    let reason: string | null = null;
    if (report) status = report.action === "accept_report" ? "owner_accepted" : "cancelled";
    else if (!assignments.get(node.assignment_id)?.available_for_future_execution) {
      status = "blocked";
      reason = "ASSIGNMENT_UNAVAILABLE";
    } else if (node.depends_on.some((id) => reports.get(id)?.action !== "accept_report")) {
      status = "blocked";
      reason = "DEPENDENCIES";
    }
    // Diagnostic only: a roster position is never an execution grant.
    const blockers: OrganizationTaskPlanView["nodes"][number]["execution_preflight"]["blockers"] = [
      "RUNTIME_NOT_CONNECTED"
    ];
    const assignment = assignments.get(node.assignment_id);
    const position = roster.get(node.assignment_id);
    if (plan.organization_version !== org.version) blockers.push("STALE_ORGANIZATION_VERSION");
    if (!assignment?.available_for_future_execution) blockers.push("ASSIGNMENT_UNAVAILABLE");
    if (position && participants.get(position.participant_id)?.kind === "human")
      blockers.push("HUMAN_ASSIGNMENT");
    if (assignment?.effective_autonomy_ceiling === "A0") blockers.push("AUTONOMY_A0");
    if (node.depends_on.some((id) => reports.get(id)?.action !== "accept_report"))
      blockers.push("DEPENDENCIES");
    if (report) blockers.push("TERMINAL_NODE");
    return {
      node_id: node.id,
      assignment_id: node.assignment_id,
      status,
      reason,
      execution_preflight: { blockers, authorized: false }
    };
  });
  return {
    ...plan,
    nodes,
    work_dag_preview: organizationWorkDagPreview(plan.input),
    execution_enabled: false
  };
}

export function validateOrganizationTaskUpdate(
  plan: OrganizationTaskPlan,
  org: StarsOrganization,
  update: OrganizationTaskUpdate
): void {
  if (
    plan.version !== update.expected_plan_version ||
    org.version !== update.expected_organization_version ||
    !update.report.trim()
  )
    invalid();
  const node = organizationTaskPlanView(plan, org).nodes.find((n) => n.node_id === update.node_id);
  if (!node || node.status === "owner_accepted" || node.status === "cancelled") invalid();
  if (update.action === "accept_report" && node?.status !== "ready_for_review") invalid();
}

/** Owner-directed transfer of an unfinished, not-yet-staged task. */
export function validateOrganizationTaskTransfer(
  plan: OrganizationTaskPlan,
  org: StarsOrganization,
  transfer: OrganizationTaskTransfer
): void {
  const node = plan.input.nodes.find((n) => n.id === transfer.node_id);
  const source = org.configuration.assignments.find((a) => a.id === node?.assignment_id);
  const target = org.configuration.assignments.find((a) => a.id === transfer.assignment_id);
  const effective = organizationAssignments(org.team_scope, org.configuration).find(
    (a) => a.assignment_id === transfer.assignment_id
  );
  if (
    plan.team_scope !== org.team_scope ||
    plan.organization_version !== org.version ||
    plan.version !== transfer.expected_plan_version ||
    org.version !== transfer.expected_organization_version ||
    transfer.confirm !== true ||
    !transfer.reason.trim() ||
    !node ||
    !source ||
    !target ||
    source.participant_id === target.participant_id ||
    plan.reports.some((r) => r.node_id === transfer.node_id) ||
    org.configuration.participants.find((p) => p.id === target.participant_id)?.kind !== "agent" ||
    !effective?.available_for_future_execution
  )
    invalid();
}

/** Explicit owner review of a manual, unstaged plan after a roster change. */
export function validateOrganizationTaskRebase(
  plan: OrganizationTaskPlan,
  org: StarsOrganization,
  request: OrganizationTaskRebase
): void {
  if (
    plan.team_scope !== org.team_scope ||
    plan.organization_version >= org.version ||
    plan.version !== request.expected_plan_version ||
    org.version !== request.expected_organization_version ||
    request.confirm !== true ||
    plan.manager_origin ||
    plan.initiative_origin ||
    plan.meeting_turn_origin
  )
    invalid();
  organizationWorkDagPreview(plan.input);
  const available = new Set(
    organizationAssignments(org.team_scope, org.configuration)
      .filter((a) => a.available_for_future_execution)
      .map((a) => a.assignment_id)
  );
  const reported = new Set(plan.reports.map((r) => r.node_id));
  if (
    plan.input.nodes.every((n) => reported.has(n.id)) ||
    plan.input.nodes.some((n) => !reported.has(n.id) && !available.has(n.assignment_id))
  )
    invalid();
}

/** Pick a bounded wave from already authorized, dependency-ready nodes.
 * Prefer the least occupied participant; never change an assignment or grant.
 * The caller supplies durable queued/running/approval counts across the team. */
export function selectOrganizationParallelWave(
  org: StarsOrganization,
  graph: Pick<WorkDag, "organization_stage" | "nodes">,
  readyNodeIds: readonly string[],
  free: number,
  activeByParticipant: ReadonlyMap<string, number>
): string[] {
  const stage = graph.organization_stage;
  if (
    !stage ||
    stage.team_scope !== org.team_scope ||
    stage.organization_version !== org.version ||
    !Number.isSafeInteger(free) ||
    free <= 0
  )
    return [];
  const participants = new Map(org.configuration.participants.map((p) => [p.id, p]));
  const effective = new Map(
    organizationAssignments(org.team_scope, org.configuration).map((a) => [a.assignment_id, a])
  );
  const assignments = new Map(stage.assignments.map((a) => [a.node_id, a]));
  const configured = new Map(org.configuration.assignments.map((a) => [a.id, a]));
  const load = new Map(activeByParticipant);
  if ([...load.values()].some((count) => !Number.isSafeInteger(count) || count < 0))
    return [];
  const ready = new Set(readyNodeIds);
  const candidates = graph.nodes.flatMap((node) => {
    const assigned = assignments.get(node.id);
    const person = participants.get(assigned?.participant_id ?? "");
    const authority = effective.get(assigned?.assignment_id ?? "");
    if (
      !ready.has(node.id) ||
      node.attempts.length ||
      node.status === "cancelled" ||
      !assigned ||
      configured.get(assigned.assignment_id)?.participant_id !== assigned.participant_id ||
      person?.kind !== "agent" ||
      !authority?.available_for_future_execution ||
      Number(authority.effective_autonomy_ceiling.slice(1)) < 2 ||
      Number(assigned.effective_autonomy_ceiling.slice(1)) < 2
    )
      return [];
    return [{ id: node.id, person }];
  });
  const totalActive = [...load.values()].reduce((sum, count) => sum + count, 0);
  const slots = Math.min(
    free,
    (org.configuration.resource_limits?.max_concurrent_work ?? Infinity) - totalActive
  );
  const result: string[] = [];
  while (result.length < slots && candidates.length) {
    const available = candidates.filter(
      ({ person }) =>
        (load.get(person.id) ?? 0) < (person.resource_limits?.max_concurrent_work ?? Infinity)
    );
    if (!available.length) break;
    // Stable sort preserves plan order for equally loaded participants.
    available.sort((a, b) => (load.get(a.person.id) ?? 0) - (load.get(b.person.id) ?? 0));
    const chosen = available[0]!;
    result.push(chosen.id);
    load.set(chosen.person.id, (load.get(chosen.person.id) ?? 0) + 1);
    candidates.splice(
      candidates.findIndex((node) => node.id === chosen.id),
      1
    );
  }
  return result;
}
