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
  report_status: "not_delivered";
};
export type OrganizationMeetingPage = { items: OrganizationMeeting[]; next_cursor: string | null };
