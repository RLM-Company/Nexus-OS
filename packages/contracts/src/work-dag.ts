import { Type, type Static } from "typebox";
import type { AutonomyLevel } from "./policy.js";
import type { WorkArtifactVersion } from "./work-runtime.js";
import type {
  ManagerWork,
  StarsInputGrant,
  OrganizationReassignment,
  OrganizationQualityGrant,
  OrganizationQualityRevision
} from "./manager-work.js";
import { isWorkDeadline, isWorkPriority } from "@cosmora/contracts/work-schedule";
export const WorkDagNodeInputSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 60, pattern: "^[a-zA-Z0-9_-]+$" }),
    title: Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" }),
    goal: Type.String({ minLength: 1, maxLength: 4000, pattern: "\\S" }),
    requires_critic: Type.Optional(Type.Boolean()),
    priority: Type.Optional(
      Type.Union([
        Type.Literal("low"),
        Type.Literal("normal"),
        Type.Literal("high"),
        Type.Literal("urgent")
      ])
    ),
    deadline: Type.Optional(
      Type.Union([Type.Null(), Type.String({ minLength: 20, maxLength: 24 })])
    ),
    depends_on: Type.Array(Type.String({ minLength: 1, maxLength: 60 }), {
      maxItems: 32,
      uniqueItems: true
    })
  },
  { additionalProperties: false }
);
export type WorkDagNodeInput = Static<typeof WorkDagNodeInputSchema>;
export const WorkDagCreateSchema = Type.Object(
  {
    client_request_id: Type.String({ minLength: 1, maxLength: 100 }),
    title: Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" }),
    nodes: Type.Array(WorkDagNodeInputSchema, { minItems: 1, maxItems: 32 })
  },
  { additionalProperties: false }
);
export type WorkDagCreate = Static<typeof WorkDagCreateSchema>;
export const WorkDagCloneSchema = Type.Object(
  {
    client_request_id: Type.String({ minLength: 1, maxLength: 100 }),
    expected_version: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    title: WorkDagCreateSchema.properties.title,
    target_project_id: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
    skills: Type.Union([Type.Literal("source"), Type.Literal("project")])
  },
  { additionalProperties: false }
);
export type WorkDagClone = Static<typeof WorkDagCloneSchema>;
export const WorkDagArchiveSchema = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    archived: Type.Boolean()
  },
  { additionalProperties: false }
);
export type WorkDagArchive = Static<typeof WorkDagArchiveSchema>;
export const WorkDagRenameSchema = Type.Object(
  {
    expected_version: WorkDagArchiveSchema.properties.expected_version,
    title: WorkDagCreateSchema.properties.title
  },
  { additionalProperties: false }
);
export type WorkDagRename = Static<typeof WorkDagRenameSchema>;
export const WorkDagEditSchema = Type.Object(
  { version: Type.Integer({ minimum: 1 }), nodes: WorkDagCreateSchema.properties.nodes },
  { additionalProperties: false }
);
export const WorkDagControlSchema = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    action: Type.Union([
      Type.Literal("run"),
      Type.Literal("retry"),
      Type.Literal("pause"),
      Type.Literal("resume"),
      Type.Literal("cancel"),
      Type.Literal("cancel_step"),
      Type.Literal("approve_step"),
      Type.Literal("resume_step"),
      Type.Literal("run_plan"),
      Type.Literal("stop_plan")
    ]),
    node_id: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
    acknowledge_cost: Type.Optional(Type.Literal(true)),
    max_model_requests: Type.Optional(Type.Integer({ minimum: 3, maximum: 96 })),
    auto_repair: Type.Optional(Type.Literal(true))
  },
  { additionalProperties: false }
);
export type WorkDagControl = Static<typeof WorkDagControlSchema>;
export type WorkDagStatus =
  "pending" | "blocked" | "running" | "completed" | "failed" | "cancelled";
export interface WorkDagAttempt {
  number: number;
  work_id: string;
  started_at: string;
  source_artifact_ids: string[];
  repair?: { rejected_attempt: number; reason: string };
  /** Selected at dispatch. Never infer a method for historical attempts. */
  repair_outcome?: "critic_pass" | "critic_rejected" | "unconfirmed";
  repair_method?:
    "recalculate" | "verify_sources" | "validate_structure" | "check_coverage" | "rebuild";
  organization_reassignment?: OrganizationReassignment;
  organization_quality?: OrganizationQualityGrant;
  organization_quality_revision?: OrganizationQualityRevision;
}
export type OrganizationReplyWait = {
  request_sequence: number;
  source_node_id: string;
  status: "waiting" | "paused" | "dispatched" | "failed" | "cancelled";
  expires_at: string;
  reply_sequence?: number;
  reason?: string;
};
export interface WorkDagNode extends WorkDagNodeInput {
  organization_wait?: OrganizationReplyWait;
  stars_input_grants?: StarsInputGrant[];
  status: WorkDagStatus;
  blocked_reason: string | null;
  attempts: WorkDagAttempt[];
  artifacts: WorkArtifactVersion[];
  result?: {
    stage: string;
    plan_summary: string | null;
    plan_instructions: string | null;
    review: { verdict: string; reason: string } | null;
    confirmation_id: string | null;
    sources: { run_id: string; provider: string; model: string; stage: string }[];
    timing?: NonNullable<ManagerWork["measured_timing"]> & {
      work_id: string;
      attempt: number;
    };
    /** Optional for old graphs. Reconcile never claims byte verification. */
    verification?: {
      file_bytes: "not_checked_by_reconcile" | "verified";
      content_review: "model_critic_pass" | "not_passed";
      code_executed: false;
      owner_accepted: false;
    };
  };
}
/** A one-shot owner grant to apply a reviewed manager proposal. */
export type OrganizationCoordination = {
  manager_work_id: string;
  target_node_ids: string[];
  policy_version: number;
  expires_at: string;
  status: "armed" | "paused" | "cancelled" | "monitoring" | "completed" | "attention";
  work_ids?: string[];
  artifact_sha256?: string;
  reason?: string;
};
export type OrganizationParallelExecution = {
  node_ids: string[];
  policy_version: number;
  max_parallel: number;
  expires_at: string;
  status: "running" | "paused" | "stopped" | "completed";
  reason?: string;
};
/** Owner-approved references only. The original bytes stay in the source Work project. */
export type StarsWorkFiles = {
  graph_id: string;
  files: {
    id: string;
    node_id: string;
    name: string;
    version: number;
    bytes: number;
    sha256: string;
  }[];
  sha256: string;
};

export interface WorkDag {
  stars_work_files?: StarsWorkFiles;
  id: string;
  project_id: string;
  owner_id: string;
  actor_id: string;
  version: number;
  client_request_id: string;
  title: string;
  mode: "active" | "paused" | "cancelled";
  /** A project-wide resume cannot release an independent Stars pause. */
  mission_paused?: true;
  archived_at?: string;
  /** Immutable organization handoff; not an agent grant or execution authorization. */
  organization_stage?: {
    team_scope: string;
    organization_version: number;
    plan_id: string;
    plan_version: number;
    assignments: Array<{
      node_id: string;
      assignment_id: string;
      participant_id: string;
      effective_autonomy_ceiling: AutonomyLevel;
    }>;
  };
  organization_coordination?: OrganizationCoordination;
  organization_parallel?: OrganizationParallelExecution;
  copied_from?: { graph_id: string; version: number; skills: "source" | "project" };
  /** Project materials captured when the first step is admitted. */
  materials_snapshot?: NonNullable<ManagerWork["materials"]>;
  /** Server-captured workflow inputs. Not a permission grant or a portable plan field. */
  workflow_context?: {
    materials: NonNullable<ManagerWork["materials"]>;
    node_budget: { max_input_tokens: number; max_output_tokens: number };
  };
  execution?: {
    status: "running" | "waiting" | "paused" | "stopped" | "completed" | "failed";
    max_model_requests: number | null;
    auto_repair?: true;
    reason: string | null;
    started_at: string;
  };
  usage?: { model_requests: number; reserved_input_tokens: number; reserved_output_tokens: number };
  execution_waves?: string[][];
  nodes: WorkDagNode[];
  events: { sequence: number; message: string; at: string }[];
  created_at: string;
  updated_at: string;
}
export function pendingWorkDagRepair(graph: Pick<WorkDag, "nodes">): WorkDagNode | undefined {
  if (graph.nodes.some((node) => node.attempts.some((attempt) => attempt.repair))) return;
  const terminal = graph.nodes.filter((node) => ["failed", "cancelled"].includes(node.status));
  const node = terminal[0];
  if (
    terminal.length === 1 &&
    node?.status === "failed" &&
    node.blocked_reason === "CRITIC_REJECTED" &&
    node.result?.review?.verdict === "FAIL" &&
    node.attempts.length > 0 &&
    node.attempts.length < 10
  )
    return node;
}

// Structural compatibility with AccountStore. Reconciliation releases a main hold
// ONLY after the canonical project ledger is committed. No new accounting table.
export interface WorkOwnerBudget {
  reserve(
    owner: string,
    runId: string,
    attempt: number,
    maxTokens: number,
    kind: "main",
    projectId: string,
    provider: string,
    model: string
  ): string;
  completeReservation(id: string, kind: "main", input: number | null, output: number | null): void;
  uncertainReservation(id: string, kind: "main"): void;
  /** Release only when local failure proves the provider was never dispatched. */
  releaseBeforeDispatch(id: string): void;
}
export interface WorkQuiescence {
  owner_id: string;
  epoch: number;
  settled: true;
}

export function validateWorkDag(nodes: WorkDagNodeInput[]): void {
  const map = new Map(nodes.map((n) => [n.id, n]));
  if (!nodes.length || nodes.length > 32 || map.size !== nodes.length)
    throw new Error("INVALID_DAG");
  const visiting = new Set<string>(),
    visited = new Set<string>();
  function visit(id: string): void {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error("DAG_CYCLE");
    const node = map.get(id);
    if (!node || new Set(node.depends_on).size !== node.depends_on.length)
      throw new Error("DAG_DEPENDENCY_MISSING");
    if (node.priority !== undefined && !isWorkPriority(node.priority))
      throw new Error("INVALID_DAG_PRIORITY");
    if (node.deadline !== undefined && node.deadline !== null && !isWorkDeadline(node.deadline))
      throw new Error("INVALID_DAG_DEADLINE");
    visiting.add(id);
    for (const dependency of node.depends_on) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of map.keys()) visit(id);
}
