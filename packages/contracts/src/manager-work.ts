import type { ProjectMemorySnapshot, WorkRuntimeProgress } from "./work-runtime.js";
import type { ChatTextAttachment } from "./chat-attachments.js";
import { Type, type Static } from "typebox";
import { EntityIdSchema } from "./primitives.js";
import type { ModelOutputCheckpoint } from "./model-output-checkpoint.js";
import type { OrganizationCommunicationGrant } from "./stars-organization-messages.js";
import type { OrganizationInitiativeOrigin } from "./stars-proactive.js";
import type { OrganizationMeetingTurnOrigin } from "./stars-organization-meetings.js";
import type { AutonomyLevel } from "./policy.js";

export type OrganizationQualityGrant = {
  source_node_id: string;
  source_work_id: string;
  artifact_refs: { id: string; sha256: string }[];
  criteria: string;
};
export type OrganizationQualityRevision = {
  review_node_id: string;
  review_work_id: string;
  report_artifact_id: string;
  report_sha256: string;
};
export type OrganizationQualityReport = {
  verdict: "PASS" | "REVISE";
  summary: string;
  findings: { severity: "minor" | "major" | "critical"; text: string; artifact_id: string }[];
};
export type OrganizationReassignment = {
  previous_work_id: string;
  assignment_id: string;
  participant_id: string;
  effective_autonomy_ceiling: AutonomyLevel;
  reason: string;
};

export const DriveWorkSourceRefSchema = Type.Object(
  {
    id: EntityIdSchema,
    connection_id: EntityIdSchema,
    source_version: Type.Integer({ minimum: 1 }),
    sha256: Type.String({ pattern: "^[a-f0-9]{64}$" })
  },
  { additionalProperties: false }
);
export type DriveWorkSourceRef = Static<typeof DriveWorkSourceRefSchema>;
export type DriveWorkSource = DriveWorkSourceRef & {
  name: string;
  source_project: string;
  snapshot_id: string;
};

export const SiteDesignBriefSchema = Type.Object(
  {
    template: Type.Union([
      Type.Literal("landing"),
      Type.Literal("portfolio"),
      Type.Literal("business"),
      Type.Literal("editorial")
    ]),
    direction: Type.Union([
      Type.Literal("minimal"),
      Type.Literal("expressive"),
      Type.Literal("editorial")
    ]),
    palette: Type.Object(
      {
        background: Type.String({ pattern: "^#[0-9a-fA-F]{6}$" }),
        text: Type.String({ pattern: "^#[0-9a-fA-F]{6}$" }),
        accent: Type.String({ pattern: "^#[0-9a-fA-F]{6}$" })
      },
      { additionalProperties: false }
    ),
    typography: Type.Union([Type.Literal("sans"), Type.Literal("serif"), Type.Literal("mono")]),
    density: Type.Union([
      Type.Literal("compact"),
      Type.Literal("balanced"),
      Type.Literal("spacious")
    ]),
    references: Type.Array(
      Type.Object(
        {
          kind: Type.Union([
            Type.Literal("link"),
            Type.Literal("text"),
            Type.Literal("image"),
            Type.Literal("research")
          ]),
          label: Type.String({ minLength: 1, maxLength: 120 }),
          note: Type.String({ minLength: 1, maxLength: 600 }),
          url: Type.Optional(Type.String({ pattern: "^https?://", maxLength: 500 }))
        },
        { additionalProperties: false }
      ),
      { maxItems: 6 }
    )
  },
  { additionalProperties: false }
);
export type SiteDesignBrief = Static<typeof SiteDesignBriefSchema>;

export const CreateManagerWorkSchema = Type.Object(
  {
    client_request_id: EntityIdSchema,
    drive_source: Type.Optional(DriveWorkSourceRefSchema),
    goal: Type.String({ minLength: 1, maxLength: 8000, pattern: "\\S" }),
    worker_role: Type.Union([Type.Literal("analyst"), Type.Literal("architect")]),
    require_critic: Type.Optional(Type.Boolean()),
    output_contract: Type.Optional(
      Type.Union([
        Type.Object(
          {
            kind: Type.Literal("presentation"),
            slide_count: Type.Integer({ minimum: 3, maximum: 8 })
          },
          { additionalProperties: false }
        ),
        Type.Object(
          {
            kind: Type.Literal("website"),
            design: Type.Optional(SiteDesignBriefSchema),
            edit_file: Type.Optional(
              Type.Object(
                {
                  path: Type.String({ pattern: "^(?:[a-z][a-z0-9-]{0,39}\\.html|styles\\.css)$" }),
                  input: Type.String({ minLength: 1, maxLength: 24000 })
                },
                { additionalProperties: false }
              )
            ),
            page_slugs: Type.Optional(
              Type.Array(
                Type.String({ pattern: "^[a-z][a-z0-9-]{0,39}$", not: { const: "index" } }),
                { minItems: 1, maxItems: 5, uniqueItems: true }
              )
            )
          },
          { additionalProperties: false }
        ),
        Type.Object({ kind: Type.Literal("supplier_comparison") }, { additionalProperties: false }),
        Type.Object(
          {
            kind: Type.Union([
              Type.Literal("pdf_field_register"),
              Type.Literal("version_change_report")
            ]),
            input: Type.String({ minLength: 1, maxLength: 240_000 })
          },
          { additionalProperties: false }
        ),
        Type.Object(
          {
            kind: Type.Literal("game_project"),
            runtime: Type.Optional(
              Type.Union([Type.Literal("canvas2d_worker"), Type.Literal("web3d_sandbox")])
            ),
            edit_file: Type.Optional(
              Type.Object(
                {
                  path: Type.Union([
                    Type.Literal("scene.html"),
                    Type.Literal("styles.css"),
                    Type.Literal("game.js")
                  ]),
                  input: Type.String({ minLength: 1, maxLength: 24000 })
                },
                { additionalProperties: false }
              )
            )
          },
          { additionalProperties: false }
        ),
        Type.Object(
          {
            kind: Type.Literal("game"),
            genre: Type.Union([
              Type.Literal("arcade"),
              Type.Literal("memory"),
              Type.Literal("quiz")
            ])
          },
          { additionalProperties: false }
        )
      ])
    ),
    max_model_requests: Type.Optional(Type.Integer({ minimum: 2, maximum: 3 })),
    // Optional explicit limits for older clients and bounded workflows.
    max_input_tokens: Type.Optional(Type.Integer({ minimum: 1000, maximum: 3_000_000 })),
    max_output_tokens: Type.Optional(Type.Integer({ minimum: 256, maximum: 300_000 }))
  },
  { additionalProperties: false }
);
export type CreateManagerWork = Static<typeof CreateManagerWorkSchema>;

export const MANAGER_WORK_CONTROL_EVENTS = {
  pause: "Пауза после текущего запроса",
  resume: "Работа продолжена",
  approve: "План подтверждён владельцем",
  cancel: "Остановлено владельцем"
} as const;

export const ManagerWorkPlanSchema = Type.Object(
  {
    summary: Type.String({ minLength: 1, maxLength: 1000 }),
    instructions: Type.String({ minLength: 1, maxLength: 6000 }),
    complexity: Type.Union([Type.Literal("simple"), Type.Literal("complex")]),
    needs_critic: Type.Boolean(),
    requires_external_actions: Type.Boolean()
  },
  { additionalProperties: false }
);
export type ManagerWorkPlan = Static<typeof ManagerWorkPlanSchema>;

// Server stores files as inert downloadable artifacts. Browser game execution is
// a separate sandboxed Worker path; no shell or host filesystem access is granted here.
export const ManagerWorkFilesSchema = Type.Object(
  {
    files: Type.Array(
      Type.Object(
        {
          name: Type.String({
            minLength: 1,
            maxLength: 100,
            pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]*\\.(md|txt|json|html|css|js|ts|py|csv|forma)$"
          }),
          content: Type.String({ minLength: 1, maxLength: 64000 })
        },
        { additionalProperties: false }
      ),
      { minItems: 1, maxItems: 8 }
    )
  },
  { additionalProperties: false }
);
export type ManagerWorkFiles = Static<typeof ManagerWorkFilesSchema>;

export const ManagerWorkReviewSchema = Type.Object(
  {
    verdict: Type.Union([Type.Literal("PASS"), Type.Literal("FAIL")]),
    reason: Type.String({ minLength: 1, maxLength: 2000 })
  },
  { additionalProperties: false }
);
export type ManagerWorkReview = Static<typeof ManagerWorkReviewSchema>;

export type ManagerWorkStage = "plan" | "draft" | "review" | "publish" | "done";
export type ManagerWorkStatus =
  | "queued"
  | "running"
  | "paused"
  | "awaiting_approval"
  | "blocked"
  | "completed"
  | "failed"
  | "cancelled";
/** Only closed server measurements. Missing duration means no observation. */
export interface WorkMeasuredTiming {
  queue_ms?: number;
  tool_ms?: number;
  model_ms?: number;
  pause_ms?: number;
  await_owner_ms?: number;
}
export const CreateSupplierWorkHandoffSchema = Type.Object(
  {
    client_request_id: EntityIdSchema,
    chat_id: EntityIdSchema,
    message_id: EntityIdSchema,
    attachment_indexes: Type.Array(Type.Integer({ minimum: 0, maximum: 3 }), {
      maxItems: 4,
      uniqueItems: true
    }),
    materials_version: Type.Integer({ minimum: 0 }),
    document_run: Type.Optional(
      Type.Object(
        {
          id: EntityIdSchema,
          version: Type.String({ minLength: 1, maxLength: 40 }),
          sources_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" })
        },
        { additionalProperties: false }
      )
    ),
    pdf_sources: Type.Optional(
      Type.Array(
        Type.Object(
          {
            file_id: EntityIdSchema,
            version: Type.String({ minLength: 1, maxLength: 40 }),
            sha256: Type.String({ pattern: "^[a-f0-9]{64}$" })
          },
          { additionalProperties: false }
        ),
        { minItems: 1, maxItems: 4 }
      )
    ),
    office_documents: Type.Optional(
      Type.Array(
        Type.Object(
          {
            name: Type.String({
              minLength: 6,
              maxLength: 160,
              pattern: "^[^/\\\\]+\\.([dD][oO][cC][xX]|[xX][lL][sS][xX])$"
            }),
            bytes: Type.String({
              minLength: 4,
              maxLength: 2_796_204,
              pattern: "^[A-Za-z0-9+/]+={0,2}$"
            })
          },
          { additionalProperties: false }
        ),
        { minItems: 1, maxItems: 4 }
      )
    )
  },
  { additionalProperties: false }
);
export type CreateSupplierWorkHandoff = Static<typeof CreateSupplierWorkHandoffSchema>;

export interface SupplierDocumentEvidence {
  analysis?: {
    id: string;
    version: string;
    sources_sha256: string;
    batches_sha256: string;
    batches: number;
    analyzed_chunks: number;
    reused_chunks: number;
  };
  sources: {
    id: string;
    version: string;
    name: string;
    sha256: string;
    bytes: number;
    coverage?: {
      pages: number | null;
      indexed_pages: number;
      unindexed_page_ranges?: Array<[number, number]>;
      chunks: number;
      analyzed_pages?: number;
      analyzed_chunks?: number;
    };
  }[];
  fields: {
    source_id: string;
    location: string;
    field: string;
    value: string;
    status: "confirmed" | "review" | "skipped";
    kind?: "literal" | "unconfirmed";
    reason_code?:
      | "formula_without_verified_value"
      | "delivery_conflict"
      | "unverified_pdf_quote"
      | "missing_source_fact"
      | "missing_pdf_text";
    reason?: string;
  }[];
}

export interface SupplierWorkHandoff {
  chat_id: string;
  message_id: string;
  message: string;
  attachment_indexes: number[];
  materials_version: number;
  inputs: { name: string; sha256: string }[];
  documents?: SupplierDocumentEvidence;
}

export interface WorkCorrectionRule {
  id: string;
  name: string;
  instructions: string;
  version: number;
  enabled: boolean;
}

export interface SupplierWorkEvidence {
  format: "kosmora.supplier-comparison-evidence.v1";
  input_sha256: string;
  source_files: SupplierWorkHandoff["inputs"];
  documents?: SupplierDocumentEvidence;
  applied_rule_versions?: { id: string; name: string; version: number; effect: string }[];
  ignored_rules?: { id: string; name: string; version: number }[];
  conflicting_rules?: SupplierWorkEvidence["applied_rule_versions"];
  checks: string[];
  disputes: {
    supplier: string;
    item_id: string | null;
    reason: string;
    reason_code?: "different_currency";
  }[];
  calculations?: {
    kind: "calculated";
    supplier: string;
    item_id: string;
    currency: string;
    quantity: number;
    unit_price: number;
    csv_column: "Известная сумма";
  }[];
}

export interface ChatWorkSource {
  chat_id: string;
  message_id: string;
  sha256: string;
  files: { name: string; sha256: string }[];
}

export interface WorkResultRevisionSource {
  work_id: string;
  version: number;
  files: { name: string; material_name: string; sha256: string }[];
}

export interface StarsInputGrant {
  mission_id: string;
  author_id: string;
  message_id: string;
  accepted_at: string;
}

export interface ManagerWork {
  id: string;
  project_id: string;
  owner_id: string;
  actor_id: string;
  request: CreateManagerWork;
  supplier_handoff?: SupplierWorkHandoff;
  chat_source?: ChatWorkSource;
  revision_source?: WorkResultRevisionSource;
  supplier_clarification?: { question: string; answer?: string };
  correction_rules?: WorkCorrectionRule[];
  materials?: {
    version?: number;
    instructions: string;
    attachments: ChatTextAttachment[];
    drive_source?: DriveWorkSource;
  };
  memory_snapshot?: ProjectMemorySnapshot;
  graph_context?: ProjectMemorySnapshot;
  task_graph?: WorkRuntimeProgress;
  result_sources?: { run_id: string; provider: string; model: string; stage: ManagerWorkStage }[];
  dag_binding?: {
    graph_id: string;
    node_id: string;
    attempt: number;
    bound: boolean;
    task_only?: true;
    organization_dispatch?: true;
    organization_quality?: OrganizationQualityGrant;
    organization_quality_revision?: OrganizationQualityRevision;
    organization_parallel?: { policy_version: number; dependency_artifact_ids: string[] };
    organization_reassignment?: OrganizationReassignment;
    organization_communication?: OrganizationCommunicationGrant;
    organization_management?: { target_node_ids: string[] };
    organization_task_creation?: { assignment_ids: string[] };
    organization_initiative?: OrganizationInitiativeOrigin;
    organization_meeting_turn?: OrganizationMeetingTurnOrigin;
    organization_delegated_by?: {
      work_id: string;
      artifact_sha256: string;
      policy_version?: number;
    };
    stars_input_grants?: StarsInputGrant[];
  };
  owner_budget_hold_id?: string | null;
  status: ManagerWorkStatus;
  stage: ManagerWorkStage;
  version: number;
  pause_requested: boolean;
  approved: boolean;
  /** Owner acceptance of the finished result. Set once; repeats are idempotent and
   * never move the timestamp or author. Separate from plan approval. */
  result_accepted_at?: string | null;
  result_accepted_by?: string | null;
  /** Work version supplied when this result was first accepted. */
  result_accepted_from_version?: number;
  inflight_run_id: string | null;
  queued_since?: string;
  paused_since?: string;
  approval_since?: string;
  measured_timing?: WorkMeasuredTiming;
  /** Bounded recovery text, never a validated artifact, plan or publication grant. */
  output_checkpoint?: ModelOutputCheckpoint;
  model_requests: number;
  reserved_input_tokens: number;
  reserved_output_tokens: number;
  plan: ManagerWorkPlan | null;
  draft: ManagerWorkFiles | null;
  review: ManagerWorkReview | null;
  /** Server-computed digests only. Never copy action payloads into shared project artifacts. */
  reviewed_proposal_hashes?: string[];
  confirmation_id: string | null;
  error_code: string | null;
  events: { sequence: number; stage: ManagerWorkStage; message: string; at: string }[];
  created_at: string;
  updated_at: string;
}
