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
    goal: Type.Optional(Type.String({ maxLength: 1000 })),
    behavior: Type.String({ minLength: 1, maxLength: 2000 }),
    instructions: Type.String({ maxLength: 8000 }),
    lifetime: Type.Union([Type.Literal("permanent"), Type.Literal("temporary")]),
    communication: Type.Optional(
      Type.Object(
        {
          tone: Type.Union([
            Type.Literal("neutral"),
            Type.Literal("friendly"),
            Type.Literal("professional"),
            Type.Literal("direct"),
            Type.Literal("analytic"),
            Type.Literal("creative"),
            Type.Literal("ironic")
          ]),
          verbosity: Type.Union([
            Type.Literal("concise"),
            Type.Literal("balanced"),
            Type.Literal("detailed")
          ]),
          address: Type.Union([
            Type.Literal("auto"),
            Type.Literal("informal"),
            Type.Literal("formal")
          ]),
          emoji: Type.Union([Type.Literal("none"), Type.Literal("moderate")]),
          language: Type.Optional(
            Type.Union([
              Type.Literal("auto"),
              Type.Literal("ru"),
              Type.Literal("en"),
              Type.Literal("es"),
              Type.Literal("fr"),
              Type.Literal("de"),
              Type.Literal("zh"),
              Type.Literal("ar"),
              Type.Literal("hi"),
              Type.Literal("ja"),
              Type.Literal("ko"),
              Type.Literal("pt"),
              Type.Literal("it"),
              Type.Literal("tr")
            ])
          )
        },
        { additionalProperties: false }
      )
    )
  },
  { additionalProperties: false }
);
/** Owner-set ceilings on retained Work reservations, not monetary balances. */
export const OrganizationResourceLimitsSchema = Type.Object(
  {
    max_model_requests: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000000 })),
    max_reserved_tokens: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000000000000 })),
    max_concurrent_work: Type.Optional(Type.Integer({ minimum: 1, maximum: 16 }))
  },
  { additionalProperties: false }
);
export type OrganizationResourceLimits = Static<typeof OrganizationResourceLimitsSchema>;
export type OrganizationResourceCounters = {
  model_requests: number;
  reserved_input_tokens: number;
  reserved_output_tokens: number;
  running_work: number;
  retained_work: number;
};
export type OrganizationResourceUsage = {
  organization_version: number;
  accounting_scope: "retained_work";
  limits: OrganizationResourceLimits | null;
  usage: OrganizationResourceCounters;
  participants: Array<{
    participant_id: string;
    limits: OrganizationResourceLimits | null;
    usage: OrganizationResourceCounters;
  }>;
};
export const OrganizationAgentAppearanceSchema = Type.Object(
  {
    skin: Type.Union([
      Type.String({
        pattern:
          "^(violet|sky|rose|ruby|mint|amber|sun|mercury|venus|earth|moon|mars|jupiter|saturn|uranus|neptune|pluto|nova|orbi|nebula|pulsar|eclipse|comet|atlas|quasar)$"
      }),
      Type.String({ pattern: "^data:image/webp;base64,[A-Za-z0-9+/]+={0,2}$", maxLength: 24576 })
    ]),
    mood: Type.String({ pattern: "^(idle|happy|wink|think|work|sleep|wow)$" }),
    planet_color: Type.Union([
      Type.Literal("sand"),
      Type.Literal("ice"),
      Type.Literal("blue"),
      Type.Literal("slate")
    ])
  },
  { additionalProperties: false }
);
export type OrganizationAgentAppearance = Static<typeof OrganizationAgentAppearanceSchema>;
const Participant = Type.Object(
  {
    id: LocalId,
    name: Title,
    kind: Type.Union([Type.Literal("agent"), Type.Literal("human")]),
    autonomy: AutonomyLevelSchema,
    status: Type.Optional(Lifecycle),
    archived: Type.Optional(Type.Boolean()),
    agent_profile: Type.Optional(AgentProfile),
    appearance: Type.Optional(OrganizationAgentAppearanceSchema),
    initiative_policy: Type.Optional(
      Type.Union([Type.Literal("disabled"), Type.Literal("manual"), Type.Literal("automatic")])
    ),
    resource_limits: Type.Optional(OrganizationResourceLimitsSchema)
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
    assignments: Type.Array(Assignment, { maxItems: 512 }),
    resource_limits: Type.Optional(OrganizationResourceLimitsSchema)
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

export type OrganizationAgentRevisionState = {
  participant: StarsOrganizationInput["participants"][number];
  assignments: StarsOrganizationInput["assignments"];
};
export type OrganizationAgentHistoryPage = {
  items: Array<{
    version: number;
    changed_by: string;
    changed_at: string;
    before: OrganizationAgentRevisionState | null;
    after: OrganizationAgentRevisionState | null;
  }>;
  next_cursor: number | null;
};
