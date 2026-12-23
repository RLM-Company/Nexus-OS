import { completeMeetingBasis } from "@cosmora/contracts";
import type {
  OrganizationMeeting,
  OrganizationMeetingEvent,
  OrganizationMeetingInput,
  OrganizationMeetingAgentTurn,
  OrganizationMeetingTurnOrigin,
  OrganizationMeetingTurnReport,
  OrganizationMeetingRoundRequest,
  OrganizationMeetingResolutionReport,
  OrganizationMeetingResolution,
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
    meeting.automatic_round?.status === "running" ||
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

/** A turn is scoped to an existing meeting participant, not an arbitrary roster entry.
 * An observer is promoted to agent only after reviewed, server-attributed speech. */
export function organizationMeetingTurnOrigin(
  meeting: OrganizationMeeting,
  org: StarsOrganization,
  project: string,
  assignmentId: string
): OrganizationMeetingTurnOrigin {
  const position = org.configuration.assignments.find((a) => a.id === assignmentId);
  const person = org.configuration.participants.find((p) => p.id === position?.participant_id);
  const assignment = organizationAssignments(org.team_scope, org.configuration).find(
    (a) => a.assignment_id === assignmentId
  );
  const context = JSON.stringify({ agenda: meeting.input.agenda, protocol: meeting.protocol });
  if (
    meeting.organization_version !== org.version ||
    meeting.team_scope !== org.team_scope ||
    meeting.protocol.status !== "open" ||
    !meeting.input.assignment_ids.includes(assignmentId) ||
    !meeting.protocol.participants.some((p) => p.id === "position:" + assignmentId) ||
    !position ||
    person?.kind !== "agent" ||
    !assignment?.available_for_future_execution ||
    Number(assignment.effective_autonomy_ceiling.slice(1)) < 2 ||
    (meeting.agent_turns?.length ?? 0) >= 8 ||
    meeting.agent_turns?.some((t) => t.project_id !== project) ||
    context.length > 20000
  )
    return invalid();
  const round = meeting.automatic_round;
  if (
    round?.status === "running" &&
    (round.input.project_id !== project ||
      round.completed_turns >= round.input.assignment_ids.length * round.input.rounds ||
      round.input.assignment_ids[round.completed_turns % round.input.assignment_ids.length] !==
        assignmentId ||
      Number(assignment.effective_autonomy_ceiling.slice(1)) < 4)
  )
    return invalid();
  return {
    ...(round?.status === "running"
      ? {
          automatic_round: {
            id: round.id,
            step: round.completed_turns,
            policy_version: round.input.expected_policy_version
          }
        }
      : {}),
    meeting_id: meeting.id,
    meeting_version: meeting.version,
    protocol_digest: meeting.protocol.digest,
    project_id: project,
    assignment_id: assignmentId,
    participant_id: person.id,
    context,
    claim_ids: meeting.protocol.claims.map((c) => c.id)
  };
}

export function applyOrganizationMeetingAgentTurn(
  meeting: OrganizationMeeting,
  org: StarsOrganization,
  origin: OrganizationMeetingTurnOrigin,
  report: OrganizationMeetingTurnReport,
  receipt: OrganizationMeetingAgentTurn
): OrganizationMeeting {
  if (origin.resolution || report.action === "resolve") return invalid();
  const expected = organizationMeetingTurnOrigin(
    meeting,
    org,
    origin.project_id,
    origin.assignment_id
  );
  if (
    JSON.stringify(expected) !== JSON.stringify(origin) ||
    receipt.meeting_version !== meeting.version ||
    receipt.project_id !== origin.project_id ||
    receipt.assignment_id !== origin.assignment_id ||
    receipt.participant_id !== origin.participant_id ||
    receipt.automatic_round_id !== origin.automatic_round?.id
  )
    return invalid();
  const participant = "position:" + origin.assignment_id;
  const before = {
    ...meeting.protocol,
    participants: meeting.protocol.participants.map((p) =>
      p.id === participant ? { ...p, role: "agent" as const, agent_id: origin.participant_id } : p
    )
  };
  let protocol: OrganizationMeeting["protocol"];
  try {
    protocol =
      report.action === "claim"
        ? addClaim(before, {
            participant_id: participant,
            kind: report.kind,
            text: report.text,
            at: receipt.accepted_at
          })
        : addObjection(before, {
            participant_id: participant,
            target_claim_id: report.target_claim_id,
            weak_point: report.weak_point,
            proposal: report.proposal,
            at: receipt.accepted_at
          });
  } catch (error) {
    if (error instanceof DeliberationError) return invalid();
    throw error;
  }
  if (
    protocol.digest === before.digest ||
    protocol.claims.length + protocol.objections.length !==
      before.claims.length + before.objections.length + 1
  )
    return invalid();
  return {
    ...meeting,
    version: meeting.version + 1,
    protocol,
    agent_turns: [...(meeting.agent_turns ?? []), receipt]
  };
}

/** A single finite, owner-authorized discussion; not authority to execute decisions. */
export function validateOrganizationMeetingRound(
  meeting: OrganizationMeeting,
  org: StarsOrganization,
  input: OrganizationMeetingRoundRequest,
  now: string
): void {
  if (
    meeting.automatic_round ||
    meeting.protocol.status !== "open" ||
    input.expected_meeting_version !== meeting.version ||
    input.expected_organization_version !== org.version ||
    meeting.organization_version !== org.version ||
    input.confirm !== true ||
    input.acknowledge_cost !== true ||
    !Number.isSafeInteger(input.expected_policy_version) ||
    input.expected_policy_version < 1 ||
    !Number.isInteger(input.rounds) ||
    input.rounds < 1 ||
    input.rounds > 2 ||
    input.assignment_ids.length < 2 ||
    input.assignment_ids.length > 4 ||
    new Set(input.assignment_ids).size !== input.assignment_ids.length ||
    (meeting.agent_turns?.length ?? 0) + input.assignment_ids.length * input.rounds > 8 ||
    !Number.isFinite(Date.parse(input.expires_at)) ||
    new Date(input.expires_at).toISOString() !== input.expires_at ||
    Date.parse(input.expires_at) <= Date.parse(now) ||
    Date.parse(input.expires_at) > Date.parse(now) + 3600000
  )
    return invalid();
  const ids = new Set<string>();
  for (const id of input.assignment_ids) {
    const origin = organizationMeetingTurnOrigin(meeting, org, input.project_id, id);
    const assignment = organizationAssignments(org.team_scope, org.configuration).find(
      (a) => a.assignment_id === id
    );
    if (
      !assignment ||
      Number(assignment.effective_autonomy_ceiling.slice(1)) < 4 ||
      ids.has(origin.participant_id)
    )
      return invalid();
    ids.add(origin.participant_id);
  }
}

/** The pinned report recipient is the only synthesizer. Follow-up proposals are
 * limited to its active, direct subordinate agent executors. */
export function organizationMeetingResolutionOrigin(
  meeting: OrganizationMeeting,
  org: StarsOrganization,
  project: string
): OrganizationMeetingTurnOrigin {
  const assignmentId = meeting.input.report_to_assignment_id;
  const position = org.configuration.assignments.find((a) => a.id === assignmentId);
  const person = org.configuration.participants.find((p) => p.id === position?.participant_id);
  const effective = new Map(
    organizationAssignments(org.team_scope, org.configuration).map((a) => [a.assignment_id, a])
  );
  const authority = effective.get(assignmentId);
  const context = JSON.stringify({ agenda: meeting.input.agenda, protocol: meeting.protocol });
  if (
    meeting.organization_version !== org.version ||
    meeting.team_scope !== org.team_scope ||
    meeting.protocol.status !== "open" ||
    meeting.resolution ||
    meeting.automatic_round?.status === "running" ||
    !meeting.protocol.claims.length ||
    !position ||
    !["chief", "manager"].includes(position.role) ||
    person?.kind !== "agent" ||
    !authority?.available_for_future_execution ||
    Number(authority.effective_autonomy_ceiling.slice(1)) < 3 ||
    meeting.agent_turns?.some((t) => t.project_id !== project) ||
    (meeting.automatic_round && meeting.automatic_round.input.project_id !== project) ||
    context.length > 20000
  )
    return invalid();
  const candidates = org.configuration.assignments
    .filter((a) => {
      const p = org.configuration.participants.find((p) => p.id === a.participant_id);
      const permission = effective.get(a.id);
      return (
        a.manager_assignment_id === assignmentId &&
        a.role === "executor" &&
        a.participant_id !== person.id &&
        p?.kind === "agent" &&
        permission?.available_for_future_execution &&
        Number(permission.effective_autonomy_ceiling.slice(1)) >= 2 &&
        meeting.input.assignment_ids.includes(a.id)
      );
    })
    .map((a) => a.id)
    .sort();
  return {
    meeting_id: meeting.id,
    meeting_version: meeting.version,
    protocol_digest: meeting.protocol.digest,
    project_id: project,
    assignment_id: assignmentId,
    participant_id: person.id,
    context,
    claim_ids: meeting.protocol.claims.map((c) => c.id),
    resolution: {
      basis_ids: [
        ...meeting.protocol.claims.map((c) => c.id),
        ...meeting.protocol.objections.map((o) => o.id)
      ],
      candidate_assignment_ids: candidates
    }
  };
}

export function concludeOrganizationMeetingWithResolution(
  meeting: OrganizationMeeting,
  org: StarsOrganization,
  origin: OrganizationMeetingTurnOrigin,
  report: OrganizationMeetingResolutionReport,
  receipt: OrganizationMeetingAgentTurn
): { protocol: OrganizationMeeting["protocol"]; decision_id: string } {
  const expected = organizationMeetingResolutionOrigin(meeting, org, origin.project_id);
  if (
    !origin.resolution ||
    JSON.stringify(expected) !== JSON.stringify(origin) ||
    receipt.meeting_version !== meeting.version ||
    receipt.project_id !== origin.project_id ||
    receipt.assignment_id !== origin.assignment_id ||
    receipt.participant_id !== origin.participant_id ||
    !completeMeetingBasis(meeting.protocol, report.basis) ||
    report.basis.some((id) => !origin.resolution!.basis_ids.includes(id)) ||
    report.tasks.some(
      (task) => !origin.resolution!.candidate_assignment_ids.includes(task.assignment_id)
    )
  )
    return invalid();
  try {
    const decided = decide(meeting.protocol, {
      moderator_id: moderator,
      text: report.text,
      basis: report.basis.join(" "),
      at: receipt.accepted_at
    });
    const decision_id = decided.decisions.at(-1)!.id;
    return { protocol: conclude(decided, moderator), decision_id };
  } catch (error) {
    if (error instanceof DeliberationError) return invalid();
    throw error;
  }
}

export function recordOrganizationMeetingResolution(
  meeting: OrganizationMeeting,
  protocol: OrganizationMeeting["protocol"],
  resolution: OrganizationMeetingResolution
): OrganizationMeeting {
  return {
    ...meeting,
    version: meeting.version + 1,
    protocol,
    resolution,
    report_status: "recorded_for_manager"
  };
}
