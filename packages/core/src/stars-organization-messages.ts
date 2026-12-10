import type {
  OrganizationMessageInput,
  OrganizationMessageRecipient,
  StarsOrganization
} from "@cosmora/contracts";
import { organizationAssignments, StarsOrganizationValidationError } from "./stars-organization.js";

/** Resolve the exact owner-addressed audience from the versioned roster.
 * This is not authorization for an agent to send, read or run a task. */
export function resolveOrganizationRecipients(
  organization: StarsOrganization,
  input: OrganizationMessageInput
): OrganizationMessageRecipient[] {
  const fail = (): never => {
    throw new StarsOrganizationValidationError();
  };
  if (!input.text.trim() || organization.version !== input.expected_version) return fail();
  const config = organization.configuration;
  const active = new Set(
    organizationAssignments(organization.team_scope, config)
      .filter((a) => a.available_for_future_execution)
      .map((a) => a.assignment_id)
  );
  const assignments = new Map(config.assignments.map((a) => [a.id, a]));
  const participants = new Map(config.participants.map((p) => [p.id, p]));
  const target = input.target;
  let ids: string[];
  switch (target.kind) {
    case "direct":
      ids = [target.assignment_id];
      break;
    case "group":
      ids = target.assignment_ids;
      if (ids.length < 2 || ids.length > 32 || new Set(ids).size !== ids.length) return fail();
      break;
    case "department":
      if (!config.departments.some((d) => d.id === target.department_id)) return fail();
      ids = config.assignments
        .filter((a) => a.department_id === target.department_id && active.has(a.id))
        .map((a) => a.id);
      break;
    case "broadcast":
      ids = config.assignments.filter((a) => active.has(a.id)).map((a) => a.id);
      break;
    case "escalation": {
      const from = assignments.get(target.assignment_id);
      if (!from || !active.has(from.id) || !from.manager_assignment_id) return fail();
      ids = [from.manager_assignment_id];
      break;
    }
  }
  if (!ids.length || ids.length > 512) return fail();
  return ids.map((id) => {
    const assignment = assignments.get(id);
    if (!assignment || !active.has(id)) return fail();
    const person = participants.get(assignment.participant_id);
    if (!person) return fail();
    return {
      assignment_id: id,
      participant_id: person.id,
      department_id: assignment.department_id,
      title: assignment.title,
      name: person.name
    };
  });
}
