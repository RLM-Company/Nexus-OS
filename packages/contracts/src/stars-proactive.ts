import { Type, type Static } from "typebox";

const Id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" });
const Version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 });
export const StarsInitiativeSourceSchema = Type.Object({
  graph_id: Type.String({ minLength: 1, maxLength: 160 }),
  node_id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
  artifact_names: Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: 2, uniqueItems: true })
}, { additionalProperties: false });
export type StarsInitiativeSource = Static<typeof StarsInitiativeSourceSchema>;
export type StarsInitiativeEvidence = {
  source_id: string;
  graph_id: string;
  graph_version: number;
  node_id: string;
  assignment_id: string;
  title: string;
  node_status: string;
  work_id: string | null;
  work_status: string | null;
  reviewed: boolean;
  artifacts: { id: string; name: string; sha256: string; content: string }[];
};
export const StarsAutomaticEvaluationSchema = Type.Object({
  project_id: Type.String({ minLength: 1, maxLength: 160 }),
  context: Type.String({ maxLength: 8000 }),
  dynamic_sources: Type.Optional(Type.Array(StarsInitiativeSourceSchema, { minItems: 1, maxItems: 4 })),
  expected_policy_version: Version,
  expires_at: Type.String({ format: "date-time" }),
  max_runs: Type.Integer({ minimum: 1, maximum: 7 }),
  confirm: Type.Literal(true),
  acknowledge_cost: Type.Literal(true)
}, { additionalProperties: false });
export type StarsAutomaticEvaluation = Static<typeof StarsAutomaticEvaluationSchema>;
export type StarsAutomaticEvaluationReceipt = {
  plan_id: string;
  graph_id: string;
  work_id: string;
};
export const StarsProactiveInputSchema = Type.Object(
  {
    client_request_id: Id,
    expected_organization_version: Version,
    assignment_id: Id,
    title: Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" }),
    goal: Type.String({ minLength: 1, maxLength: 2000, pattern: "\\S" }),
    due_at: Type.String({ format: "date-time" }),
    mode: Type.Union([Type.Literal("once"), Type.Literal("daily")]),
    automatic_evaluation: Type.Optional(StarsAutomaticEvaluationSchema)
  },
  { additionalProperties: false }
);
export type StarsProactiveInput = Static<typeof StarsProactiveInputSchema>;
export const StarsProactiveActionSchema = Type.Object(
  {
    expected_version: Version,
    action: Type.Union([Type.Literal("dismiss"), Type.Literal("cancel")])
  },
  { additionalProperties: false }
);
export type StarsProactiveAction = Static<typeof StarsProactiveActionSchema>;
export type StarsProactiveRule = {
  id: string;
  team_scope: string;
  organization_version: number;
  version: number;
  input: StarsProactiveInput;
  due_at: string;
  status: "scheduled" | "pending_review" | "completed" | "cancelled" | "blocked";
  occurrence: { due_at: string; recorded_at: string } | null;
  recorded_count: number;
  created_by: string;
  created_at: string;
  execution_enabled: false;
  automatic_run?: StarsAutomaticEvaluationReceipt | null;
  automatic_block_reason?: "AUTHORITY_CHANGED" | "ADMISSION_FAILED" | "RUN_FAILED";
};
export type OrganizationInitiativeOrigin = {
  rule_id: string;
  rule_version: number;
  due_at: string;
  project_id: string;
  context: string;
  automatic_policy_version?: number;
  dynamic_evidence?: StarsInitiativeEvidence[];
};
export type OrganizationInitiativeReport = {
  decision: "NO_ACTION" | "PROPOSE" | "INSUFFICIENT_CONTEXT";
  summary: string;
  proposed_tasks: string[];
  evidence_refs?: string[];
};
export type StarsProactivePage = { items: StarsProactiveRule[]; next_cursor: string | null };
