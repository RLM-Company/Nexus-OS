import type {
  OrganizationMeeting,
  OrganizationMeetingEvent,
  OrganizationMeetingInput,
  StarsOrganization
} from "@cosmora/contracts";
import { organizationAssignments, StarsOrganizationValidationError } from "./stars-organization.js";
import {
  addClaim,
  addObjection,
  conclude,
  createDeliberation,
  decide,
  DeliberationError
} from "./stars-deliberation.js";

const moderator = "owner-moderator";
const invalid = (): never => {
  throw new StarsOrganizationValidationError();
};

export function validateOrganizationMeeting(
  org: StarsOrganization,
  input: OrganizationMeetingInput
): void {
  if (
    org.version !== input.expected_version ||
    !input.title.trim() ||
    !input.agenda.length ||
    input.agenda.some((item) => !item.trim())
  )
    invalid();
  const active = new Set(
    organizationAssignments(org.team_scope, org.configuration)
      .filter((a) => a.available_for_future_execution)
      .map((a) => a.assignment_id)
  );
  if (
    !input.assignment_ids.length ||
    input.assignment_ids.length > 16 ||
    new Set(input.assignment_ids).size !== input.assignment_ids.length ||
    input.assignment_ids.some((id) => !active.has(id))
  )
    invalid();
  const manager = org.configuration.assignments.find((a) => a.id === input.report_to_assignment_id);
  if (!manager || manager.role === "executor" || !active.has(manager.id)) invalid();
}

export function createOrganizationMeeting(
  id: string,
  org: StarsOrganization,
  actor: string,
  input: OrganizationMeetingInput,
  at: string
): OrganizationMeeting {
  validateOrganizationMeeting(org, input);
  return {
    id,
    team_scope: org.team_scope,
    organization_version: org.version,
    version: 1,
    input,
    created_by: actor,
    created_at: at,
    protocol: createDeliberation({
      meeting_id: id,
      topic: input.title,
      moderator_id: moderator,
      participants: [
        { id: moderator, role: "moderator" },
        ...input.assignment_ids.map((id) => ({ id: "position:" + id, role: "observer" as const }))
      ]
    }),
    audit: [],
    execution_enabled: false,
    report_status: "not_delivered"
  };
}

/** Only an authenticated owner records speech. Roster observers cannot be impersonated. */
export function applyOrganizationMeetingEvent(
  meeting: OrganizationMeeting,
  org: StarsOrganization,
  actor: string,
  event: OrganizationMeetingEvent,
  at: string
): OrganizationMeeting {
  if (
    meeting.team_scope !== org.team_scope ||
    meeting.version !== event.expected_meeting_version ||
    org.version !== event.expected_organization_version ||
    meeting.protocol.status !== "open" ||
    meeting.audit.length >= 128
  )
    return invalid();
  // The participant/recipient snapshot is fixed. A later roster revision requires
  // an explicit new meeting rather than silently changing the audience.
  if (meeting.organization_version !== org.version) return invalid();
  let protocol = meeting.protocol;
  try {
    switch (event.action) {
      case "claim":
        protocol = addClaim(protocol, {
          participant_id: moderator,
          kind: event.kind,
          text: event.text,
          at
        });
        break;
      case "object":
        protocol = addObjection(protocol, {
          participant_id: moderator,
          target_claim_id: event.target_claim_id,
          weak_point: event.weak_point,
          proposal: event.proposal,
          at
        });
        break;
      case "decide":
        protocol = decide(protocol, {
          moderator_id: moderator,
          text: event.text,
          basis: event.basis.join(" "),
          ...(event.changed_from ? { changed_from: event.changed_from } : {}),
          at
        });
        break;
      case "conclude":
        protocol = conclude(protocol, moderator);
        break;
    }
  } catch (error) {
    if (error instanceof DeliberationError) return invalid();
    throw error;
  }
  return {
    ...meeting,
    version: meeting.version + 1,
    protocol,
    audit: [...meeting.audit, { request: event, actor_id: actor, at }]
  };
}
