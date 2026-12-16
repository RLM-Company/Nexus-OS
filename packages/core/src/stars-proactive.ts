import type { StarsOrganization } from "@cosmora/contracts";
import { organizationAssignments } from "./stars-organization.js";

/** A planning ceiling only, never a runtime permission. */
export function canProposeOrganizationInitiative(
  org: StarsOrganization,
  assignmentId: string
): boolean {
  const assignment = org.configuration.assignments.find((a) => a.id === assignmentId);
  const participant = org.configuration.participants.find(
    (p) => p.id === assignment?.participant_id
  );
  if (!assignment || participant?.kind !== "agent" || participant.initiative_policy === "disabled")
    return false;
  const view = organizationAssignments(org.team_scope, org.configuration).find(
    (a) => a.assignment_id === assignmentId
  );
  return Boolean(
    view?.available_for_future_execution && Number(view.effective_autonomy_ceiling.slice(1)) >= 2
  );
}

/** A4 organization authority is necessary but not sufficient for scheduled model use. */
export function canAutoEvaluateOrganizationInitiative(
  org: StarsOrganization,
  assignmentId: string
): boolean {
  const assignment = org.configuration.assignments.find((a) => a.id === assignmentId);
  const participant = org.configuration.participants.find(
    (p) => p.id === assignment?.participant_id
  );
  return (
    participant?.initiative_policy !== "manual" &&
    canProposeOrganizationInitiative(org, assignmentId) &&
    organizationAssignments(org.team_scope, org.configuration).some(
      (a) => a.assignment_id === assignmentId && Number(a.effective_autonomy_ceiling.slice(1)) >= 4
    )
  );
}
