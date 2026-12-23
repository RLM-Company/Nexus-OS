import { Type, type Static } from "typebox";

const Id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" });
const Version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 });
const Text = Type.String({ minLength: 1, maxLength: 2000, pattern: "\\S" });
const ClaimKind = Type.Union([
  Type.Literal("fact"),
  Type.Literal("hypothesis"),
  Type.Literal("argument_for"),
  Type.Literal("argument_against")
]);
export const OrganizationMeetingInputSchema = Type.Object(
  {
    client_request_id: Id,
    expected_version: Version,
    title: Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" }),
    agenda: Type.Array(Text, { minItems: 1, maxItems: 12 }),
    assignment_ids: Type.Array(Id, { minItems: 1, maxItems: 16, uniqueItems: true }),
    report_to_assignment_id: Id
  },
  { additionalProperties: false }
);
export type OrganizationMeetingInput = Static<typeof OrganizationMeetingInputSchema>;
const common = {
  client_request_id: Id,
  expected_meeting_version: Version,
  expected_organization_version: Version
};
export const OrganizationMeetingEventSchema = Type.Union([
  Type.Object(
    { ...common, action: Type.Literal("claim"), kind: ClaimKind, text: Text },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      ...common,
      action: Type.Literal("object"),
      target_claim_id: Id,
      weak_point: Text,
      proposal: Text
    },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      ...common,
      action: Type.Literal("decide"),
      text: Text,
      basis: Type.Array(Id, { minItems: 1, maxItems: 32, uniqueItems: true }),
      changed_from: Type.Optional(Id)
    },
    { additionalProperties: false }
  ),
  Type.Object({ ...common, action: Type.Literal("conclude") }, { additionalProperties: false })
]);
export type OrganizationMeetingEvent = Static<typeof OrganizationMeetingEventSchema>;

const turnVersions = {
  expected_meeting_version: Version,
  expected_organization_version: Version,
  project_id: Type.String({ minLength: 1, maxLength: 160 }),
  confirm: Type.Literal(true)
};
export const OrganizationMeetingTurnRequestSchema = Type.Object(
  {
    ...turnVersions,
    assignment_id: Id,
    acknowledge_cost: Type.Literal(true)
  },
  { additionalProperties: false }
);
export type OrganizationMeetingTurnRequest = Static<typeof OrganizationMeetingTurnRequestSchema>;
export const OrganizationMeetingTurnApplySchema = Type.Object(
  {
    ...turnVersions,
    work_id: Type.String({ minLength: 1, maxLength: 160 }),
    artifact_sha256: Type.String({ pattern: "^[0-9a-f]{64}$" })
  },
  { additionalProperties: false }
);
export type OrganizationMeetingTurnApply = Static<typeof OrganizationMeetingTurnApplySchema>;
export const OrganizationMeetingResolutionRequestSchema = Type.Object(
  {
    ...turnVersions,
    acknowledge_cost: Type.Literal(true)
  },
  { additionalProperties: false }
);
export type OrganizationMeetingResolutionRequest = Static<
  typeof OrganizationMeetingResolutionRequestSchema
>;
export const OrganizationMeetingResolutionApplySchema = Type.Object(
  {
    ...OrganizationMeetingTurnApplySchema.properties,
    prepare_tasks: Type.Boolean()
  },
  { additionalProperties: false }
);
export type OrganizationMeetingResolutionApply = Static<
  typeof OrganizationMeetingResolutionApplySchema
>;
export type OrganizationMeetingResolutionReport = {
  action: "resolve";
  text: string;
  basis: string[];
  tasks: { title: string; goal: string; assignment_id: string }[];
};
export type OrganizationMeetingResolution = {
  receipt: OrganizationMeetingAgentTurn;
  report: OrganizationMeetingResolutionReport;
  decision_id: string;
  message_sequence: number;
  prepare_tasks: boolean;
  task_plan: { plan_id: string; graph_id: string } | null;
};
export const OrganizationMeetingRoundRequestSchema = Type.Object(
  {
    ...turnVersions,
    client_request_id: Id,
    assignment_ids: Type.Array(Id, { minItems: 2, maxItems: 4, uniqueItems: true }),
    rounds: Type.Integer({ minimum: 1, maximum: 2 }),
    expected_policy_version: Version,
    expires_at: Type.String({ format: "date-time" }),
    acknowledge_cost: Type.Literal(true)
  },
  { additionalProperties: false }
);
export type OrganizationMeetingRoundRequest = Static<typeof OrganizationMeetingRoundRequestSchema>;
export const OrganizationMeetingRoundStopSchema = Type.Object(
  {
    expected_meeting_version: Version,
    round_id: Type.String({ pattern: "^[a-f0-9-]{36}$" }),
    confirm: Type.Literal(true)
  },
  { additionalProperties: false }
);
export type OrganizationMeetingRoundStop = Static<typeof OrganizationMeetingRoundStopSchema>;
export type OrganizationMeetingRoundReceipt = {
  plan_id: string;
  graph_id: string;
  work_id: string;
};
export type OrganizationMeetingRound = {
  id: string;
  input: OrganizationMeetingRoundRequest;
  authorized_by: string;
  authorized_at: string;
  status: "running" | "completed" | "stopped";
  completed_turns: number;
  pending: OrganizationMeetingRoundReceipt | null;
  reason?:
    "OWNER_STOPPED" | "AUTHORITY_CHANGED" | "EXECUTION_FAILED" | "RESTART_REQUIRES_NEW_GRANT";
};
export type OrganizationMeetingTurnOrigin = {
  meeting_id: string;
  meeting_version: number;
  protocol_digest: string;
  project_id: string;
  assignment_id: string;
  participant_id: string;
  context: string;
  claim_ids: string[];
  automatic_round?: { id: string; step: number; policy_version: number };
  resolution?: { basis_ids: string[]; candidate_assignment_ids: string[] };
};
export type OrganizationMeetingTurnReport =
  | { action: "claim"; kind: "hypothesis" | "argument_for" | "argument_against"; text: string }
  | { action: "object"; target_claim_id: string; weak_point: string; proposal: string }
  | OrganizationMeetingResolutionReport;
export type OrganizationMeetingAgentTurn = {
  meeting_version: number;
  project_id: string;
  plan_id: string;
  graph_id: string;
  work_id: string;
  assignment_id: string;
  participant_id: string;
  artifact_sha256: string;
  accepted_by: string;
  accepted_at: string;
  automatic_round_id?: string;
};

/** Wire representation of the existing Stars deliberation, restricted to owner-recorded turns. */
export type OrganizationMeetingProtocol = {
  format: "kosmora.stars-deliberation.v1";
  meeting_id: string;
  topic: string;
  moderator_id: string;
  participants: Array<{ id: string; role: "moderator" | "agent" | "observer"; agent_id?: string }>;
  claims: Array<{
    id: string;
    participant_id: string;
    kind: Static<typeof ClaimKind>;
    text: string;
    at: string;
  }>;
  objections: Array<{
    id: string;
    participant_id: string;
    target_claim_id: string;
    weak_point: string;
    proposal: string;
    at: string;
  }>;
  decisions: Array<{
    id: string;
    text: string;
    basis: string;
    changed_from: string | null;
    decided_by: string;
    at: string;
  }>;
  status: "open" | "concluded";
  digest: string;
};
export type OrganizationMeeting = {
  id: string;
  team_scope: string;
  organization_version: number;
  version: number;
  input: OrganizationMeetingInput;
  created_by: string;
  created_at: string;
  protocol: OrganizationMeetingProtocol;
  audit: Array<{ request: OrganizationMeetingEvent; actor_id: string; at: string }>;
  execution_enabled: false;
  agent_turns?: OrganizationMeetingAgentTurn[];
  automatic_round?: OrganizationMeetingRound;
  resolution?: OrganizationMeetingResolution;
  report_status: "not_delivered" | "recorded_for_manager";
};
export type OrganizationMeetingPage = { items: OrganizationMeeting[]; next_cursor: string | null };

/** A manager may not cherry-pick one side of a disputed claim. */
export function completeMeetingBasis(
  protocol: Pick<OrganizationMeetingProtocol, "claims" | "objections">,
  basis: string[]
) {
  const ids = new Set(basis);
  return (
    ids.size === basis.length &&
    protocol.claims.some((c) => ids.has(c.id)) &&
    protocol.objections.every((o) => ids.has(o.target_claim_id) === ids.has(o.id))
  );
}
