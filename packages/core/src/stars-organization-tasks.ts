import {
  validateWorkDag,
  type OrganizationTaskPlanInput,
  type OrganizationTaskPlan,
  type OrganizationTaskPlanView,
  type OrganizationTaskUpdate,
  type StarsOrganization,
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

/** Manual review state only. The existing Work DAG remains the sole execution engine. */
export function organizationTaskPlanView(
  plan: OrganizationTaskPlan,
  org: StarsOrganization
): OrganizationTaskPlanView {
  if (plan.team_scope !== org.team_scope) return invalid();
  const available = new Set(
    organizationAssignments(org.team_scope, org.configuration)
      .filter((a) => a.available_for_future_execution)
      .map((a) => a.assignment_id)
  );
  const reports = new Map(plan.reports.map((r) => [r.node_id, r]));
  const nodes: OrganizationTaskPlanView["nodes"] = plan.input.nodes.map((node) => {
    const report = reports.get(node.id);
    let status: OrganizationTaskPlanView["nodes"][number]["status"] = "ready_for_review";
    let reason: string | null = null;
    if (report) status = report.action === "accept_report" ? "owner_accepted" : "cancelled";
    else if (!available.has(node.assignment_id)) {
      status = "blocked";
      reason = "ASSIGNMENT_UNAVAILABLE";
    } else if (node.depends_on.some((id) => reports.get(id)?.action !== "accept_report")) {
      status = "blocked";
      reason = "DEPENDENCIES";
    }
    return { node_id: node.id, assignment_id: node.assignment_id, status, reason };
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
