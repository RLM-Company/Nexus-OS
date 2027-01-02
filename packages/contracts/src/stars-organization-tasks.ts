import { Type, type Static } from "typebox";
import type { OrganizationInitiativeOrigin } from "./stars-proactive.js";
import type { OrganizationMeetingTurnOrigin } from "./stars-organization-meetings.js";
import { WorkDagCreateSchema, WorkDagNodeInputSchema, type WorkDagCreate } from "./work-dag.js";

const Id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" });
const Version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 });
export const OrganizationTaskPlanInputSchema = Type.Object(
  {
    client_request_id: Id,
    expected_version: Version,
    title: WorkDagCreateSchema.properties.title,
    nodes: Type.Array(
      Type.Object(
        {
          ...WorkDagNodeInputSchema.properties,
          assignment_id: Id
        },
        { additionalProperties: false }
      ),
      { minItems: 1, maxItems: 32 }
    )
  },
  { additionalProperties: false }
);
export type OrganizationTaskPlanInput = Static<typeof OrganizationTaskPlanInputSchema>;
export const OrganizationTaskUpdateSchema = Type.Object(
  {
    expected_plan_version: Version,
    expected_organization_version: Version,
    node_id: Type.String({ minLength: 1, maxLength: 60 }),
    action: Type.Union([Type.Literal("accept_report"), Type.Literal("cancel")]),
    report: Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" })
  },
  { additionalProperties: false }
);
export type OrganizationTaskUpdate = Static<typeof OrganizationTaskUpdateSchema>;
export const OrganizationTaskTransferSchema = Type.Object(
  {
    expected_plan_version: Version,
    expected_organization_version: Version,
    node_id: Type.String({ minLength: 1, maxLength: 60 }),
    assignment_id: Id,
    reason: Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" }),
    confirm: Type.Literal(true)
  },
  { additionalProperties: false }
);
export type OrganizationTaskTransfer = Static<typeof OrganizationTaskTransferSchema>;

export const OrganizationTaskRebaseSchema = Type.Object(
  {
    expected_plan_version: Version,
    expected_organization_version: Version,
    confirm: Type.Literal(true)
  },
  { additionalProperties: false }
);
export type OrganizationTaskRebase = Static<typeof OrganizationTaskRebaseSchema>;

export type OrganizationTaskPlan = {
  id: string;
  team_scope: string;
  organization_version: number;
  version: number;
  input: OrganizationTaskPlanInput;
  created_by: string;
  manager_origin?: {
    plan_id: string;
    graph_id: string;
    work_id: string;
    artifact_sha256: string;
    project_id?: string;
    cycle_rule_id?: string;
  };
  initiative_origin?: OrganizationInitiativeOrigin;
  meeting_turn_origin?: OrganizationMeetingTurnOrigin;
  created_at: string;
  rebases?: Array<{
    from_organization_version: number;
    to_organization_version: number;
    plan_version: number;
    actor_id: string;
    at: string;
  }>;
  transfers?: Array<{
    node_id: string;
    from_assignment_id: string;
    to_assignment_id: string;
    reason: string;
    actor_id: string;
    at: string;
    organization_version: number;
    plan_version: number;
  }>;
  reports: Array<{
    node_id: string;
    action: OrganizationTaskUpdate["action"];
    report: string;
    actor_id: string;
    at: string;
    organization_version: number;
  }>;
};
export type OrganizationTaskPlanView = OrganizationTaskPlan & {
  nodes: Array<{
    node_id: string;
    assignment_id: string;
    status: "ready_for_review" | "blocked" | "owner_accepted" | "cancelled";
    reason: string | null;
    execution_preflight: {
      blockers: Array<
        | "RUNTIME_NOT_CONNECTED"
        | "STALE_ORGANIZATION_VERSION"
        | "ASSIGNMENT_UNAVAILABLE"
        | "HUMAN_ASSIGNMENT"
        | "AUTONOMY_A0"
        | "DEPENDENCIES"
        | "TERMINAL_NODE"
      >;
      authorized: false;
    };
  }>;
  work_dag_preview: WorkDagCreate;
  execution_enabled: false;
};
export type OrganizationTaskPlanPage = {
  items: OrganizationTaskPlanView[];
  next_cursor: string | null;
};

export const OrganizationHandoverSchema = Type.Object(
  {
    assignment_id: Id,
    confirm: Type.Literal(true),
    tasks: Type.Array(
      Type.Object(
        {
          plan_id: Id,
          plan_version: Version,
          node_id: OrganizationTaskTransferSchema.properties.node_id
        },
        { additionalProperties: false }
      ),
      { minItems: 1, maxItems: 500 }
    )
  },
  { additionalProperties: false }
);
export type OrganizationHandover = Static<typeof OrganizationHandoverSchema>;
export type OrganizationOpenTask = OrganizationHandover["tasks"][number] & {
  participant_id: string;
  title: string;
  plan_title: string;
};
