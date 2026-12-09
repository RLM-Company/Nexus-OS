import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { AutonomyLevelSchema } from "./policy.js";

const LocalId = Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" });
const Title = Type.String({ minLength: 1, maxLength: 120 });
const NullableId = Type.Union([LocalId, Type.Null()]);
const Department = Type.Object(
  {
    id: LocalId,
    name: Title,
    parent_id: NullableId,
    autonomy: AutonomyLevelSchema
  },
  { additionalProperties: false }
);
const Lifecycle = Type.Union([
  Type.Literal("active"),
  Type.Literal("paused"),
  Type.Literal("retired")
]);
const AgentProfile = Type.Object(
  {
    function: Title,
    behavior: Type.String({ minLength: 1, maxLength: 2000 }),
    instructions: Type.String({ maxLength: 8000 }),
    lifetime: Type.Union([Type.Literal("permanent"), Type.Literal("temporary")])
  },
  { additionalProperties: false }
);
const Participant = Type.Object(
  {
    id: LocalId,
    name: Title,
    kind: Type.Union([Type.Literal("agent"), Type.Literal("human")]),
    autonomy: AutonomyLevelSchema,
    status: Type.Optional(Lifecycle),
    agent_profile: Type.Optional(AgentProfile)
  },
  { additionalProperties: false }
);
const Assignment = Type.Object(
  {
    id: LocalId,
    participant_id: LocalId,
    department_id: LocalId,
    manager_assignment_id: NullableId,
    role: Type.Union([Type.Literal("chief"), Type.Literal("manager"), Type.Literal("executor")]),
    title: Title,
    autonomy: AutonomyLevelSchema,
    status: Type.Optional(Lifecycle),
    instructions: Type.Optional(Type.String({ maxLength: 8000 }))
  },
  { additionalProperties: false }
);

/** Structural safety bounds, not subscription entitlements. No field grants runtime access. */
export const StarsOrganizationInputSchema = Type.Object(
  {
    name: Title,
    autonomy: AutonomyLevelSchema,
    departments: Type.Array(Department, { maxItems: 128 }),
    participants: Type.Array(Participant, { maxItems: 256 }),
    assignments: Type.Array(Assignment, { maxItems: 512 })
  },
  { additionalProperties: false }
);
export type StarsOrganizationInput = Static<typeof StarsOrganizationInputSchema>;
export const isStarsOrganizationInput = (value: unknown): value is StarsOrganizationInput =>
  Value.Check(StarsOrganizationInputSchema, value);
export const STARS_ORGANIZATION_PREFIX = "org-draft-v1:";
export const isStarsOrganizationScope = (id: string): boolean =>
  id.startsWith(STARS_ORGANIZATION_PREFIX);

export type StarsOrganization = {
  kind: "organization_draft_v1";
  team_scope: string;
  version: number;
  configuration: StarsOrganizationInput;
  changed_by: string;
  changed_at: string;
  management_receipt?: {
    proposal_id: string;
    base_version: number;
    source: "template" | "candidate";
  };
};
