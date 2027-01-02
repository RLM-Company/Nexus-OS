import { ProjectCorrectionRuleStore } from "./project-correction-rule-store.js";
import { ProjectSourceStore } from "./project-source-store.js";
import { WorkSkillStore } from "./work-skill-store.js";
import { WorkflowStore } from "./workflow-store.js";
import { WorkDagStore } from "./work-dag-store.js";
import { StarsOrgStore } from "./stars-org-store.js";
import { PolicyStore } from "./policy-store.js";
import { automationTransaction } from "./project-automation-store.js";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  completeMeetingBasis,
  type OrganizationMeetingProtocol,
  WORK_EXECUTION_CONCURRENCY,
  isValidChatAttachments,
  type ChatTextAttachment,
  type DriveWorkSource,
  type CreateManagerWork,
  type ManagerWork,
  type ManagerWorkFiles,
  type OrganizationMessage,
  type OrganizationMessageArtifact,
  type OrganizationQualityGrant,
  type OrganizationQualityReport,
  type OrganizationQualityRevision,
  type OrganizationTaskPlan,
  type OrganizationTaskPlanInput,
  type OrganizationResourceLimits,
  type OrganizationResourceCounters,
  type OrganizationResourceUsage,
  type OrganizationInitiativeReport,
  type OrganizationInitiativeOrigin,
  type OrganizationInitiativeActionReport,
  type StarsInitiativeSource,
  type StarsInitiativeEvidence,
  type OrganizationMeeting,
  type OrganizationMeetingTurnReport,
  type StarsInputGrant,
  type StarsProactiveRule,
  type WorkDag,
  type StarsOrganization
} from "@cosmora/contracts";
import { ProjectMemoryStore } from "./project-memory-store.js";
import { ContextMemoryStore } from "./context-memory-store.js";
import { WorkRuntimeStore } from "./work-runtime-store.js";
import { ProjectStore } from "./project-store.js";

export class ManagerWorkConflict extends Error {}
type VerifiedDriveMaterial = {
  source: DriveWorkSource;
  attachment: ChatTextAttachment;
  assertCurrent: () => void;
};
type WorkInputSnapshot = {
  source?: NonNullable<ManagerWork["chat_source"]>;
  attachments: ChatTextAttachment[];
  revision?: NonNullable<ManagerWork["revision_source"]>;
  priorMaterials?: ManagerWork["materials"];
};
type WorkPrivacySnapshot = Readonly<{
  owner_id: string;
  work_epoch: number;
  global_epoch: number;
  affected_ids: readonly string[];
}>;

const parallelQueueHold = `(json_extract(w.state_json, '$.dag_binding.organization_parallel') IS NOT NULL
  AND EXISTS (SELECT 1 FROM work_dags g
    WHERE g.id=json_extract(w.state_json, '$.dag_binding.graph_id')
      AND g.owner_id=w.owner_id AND g.project_id=w.project_id
      AND json_extract(g.state_json,'$.organization_parallel.status')='paused'
      AND json_extract(g.state_json,'$.organization_parallel.reason') IN ('RESTART_REQUIRES_RESUME','OWNER_PAUSED','PARALLEL_TASK_FAILED')
      AND json_extract(g.state_json,'$.organization_parallel.expires_at') > strftime('%Y-%m-%dT%H:%M:%fZ','now')))`;

export class ManagerWorkStore {
  private readonly privacySnapshots = new Map<string, WorkPrivacySnapshot>();
  readonly dag: WorkDagStore;
  readonly workflows: WorkflowStore;
  readonly skills: WorkSkillStore;
  readonly memory: ProjectMemoryStore;
  readonly contextMemory: ContextMemoryStore;
  readonly runtime: WorkRuntimeStore;
  readonly correctionRules: ProjectCorrectionRuleStore;
  readonly sources: ProjectSourceStore;
  private readonly maxConcurrentWork: number;
  private readonly ownerWorkCap: ((owner: string) => number | null) | undefined;
  constructor(
    private readonly sqlite: DatabaseSync,
    options: {
      maxConcurrentWork?: number;
      maxOwnerConcurrentWork?: (ownerId: string) => number | null;
    } = {}
  ) {
    const cap = options.maxConcurrentWork ?? WORK_EXECUTION_CONCURRENCY;
    if (!Number.isInteger(cap) || cap < 1 || cap > 16)
      throw new Error("Invalid Work execution concurrency");
    this.maxConcurrentWork = cap;
    this.ownerWorkCap = options.maxOwnerConcurrentWork;
    this.dag = new WorkDagStore(sqlite);
    this.workflows = new WorkflowStore(sqlite);
    this.skills = new WorkSkillStore(sqlite);
    this.memory = new ProjectMemoryStore(sqlite);
    this.contextMemory = new ContextMemoryStore(sqlite);
    this.runtime = new WorkRuntimeStore(sqlite);
    this.correctionRules = new ProjectCorrectionRuleStore(sqlite);
    this.sources = new ProjectSourceStore(sqlite);
  }

  /** Durable privacy fence: prevents a queued Work task from starting during export/delete. */
  ownerWritable(ownerId: string): boolean {
    return (
      !this.sqlite
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(ownerId) &&
      !this.sqlite
        .prepare("SELECT 1 FROM work_owner_fences WHERE owner_id=? AND fenced=1")
        .get(ownerId)
    );
  }

  assertWritable(ownerId: string): void {
    if (
      this.sqlite
        .prepare("SELECT 1 FROM work_owner_fences WHERE owner_id = ? AND fenced = 1")
        .get(ownerId)
    )
      throw new ManagerWorkConflict("OWNER_QUIESCED");
    if (!this.ownerWritable(ownerId)) throw new ManagerWorkConflict("OWNER_DATA_FENCED");
  }
  holds(): string[] {
    return (
      this.sqlite
        .prepare(
          "SELECT json_extract(state_json, '$.owner_budget_hold_id') AS id FROM manager_work WHERE json_extract(state_json, '$.owner_budget_hold_id') IS NOT NULL"
        )
        .all() as { id: string }[]
    ).map((r) => r.id);
  }
  /** Global privacy has already frozen user-data inserts: fence without checkpoints. */
  fencePrivacySnapshot(ownerId: string): WorkPrivacySnapshot {
    const snapshot = this.transaction(() => {
      const global = this.sqlite
        .prepare("SELECT state,epoch FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
        .get(ownerId) as { state: string; epoch: number } | undefined;
      if (global?.state !== "quiescing")
        throw new ManagerWorkConflict("GLOBAL_PRIVACY_FENCE_REQUIRED");
      this.sqlite
        .prepare(
          "INSERT INTO work_owner_fences(owner_id,epoch,fenced) VALUES (?,1,1) ON CONFLICT(owner_id) DO UPDATE SET epoch=epoch+1,fenced=1"
        )
        .run(ownerId);
      const local = this.sqlite
        .prepare("SELECT epoch FROM work_owner_fences WHERE owner_id=?")
        .get(ownerId) as { epoch: number };
      const affected = this.sqlite
        .prepare(
          "SELECT w.id FROM manager_work w JOIN projects p ON p.id=w.project_id WHERE w.owner_id=? AND p.owner_id=? AND json_extract(w.state_json,'$.status') IN ('queued','running')"
        )
        .all(ownerId, ownerId) as { id: string }[];
      return Object.freeze({
        owner_id: ownerId,
        work_epoch: local.epoch,
        global_epoch: global.epoch,
        affected_ids: Object.freeze(affected.map((row) => row.id))
      });
    });
    this.privacySnapshots.set(ownerId, snapshot);
    return snapshot;
  }
  /** Trusted terminal reconciliation of the exact interrupted IDs; never a provider replay. */
  resumePrivacySnapshot(snapshot: WorkPrivacySnapshot): void {
    if (this.privacySnapshots.get(snapshot.owner_id) !== snapshot)
      throw new ManagerWorkConflict("UNKNOWN_PRIVACY_SNAPSHOT");
    this.transaction(() => {
      const global = this.sqlite
        .prepare("SELECT state,epoch FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
        .get(snapshot.owner_id) as { state: string; epoch: number } | undefined;
      if (global?.state !== "active" || global.epoch !== snapshot.global_epoch)
        throw new ManagerWorkConflict("OWNER_DATA_FENCED");
      this.releaseOwnerFence(snapshot.owner_id, snapshot.work_epoch);
      for (const id of snapshot.affected_ids) {
        const work = this.get(id, snapshot.owner_id);
        if (!work) throw new ManagerWorkConflict("PRIVACY_WORK_MISSING");
        if (!["queued", "running"].includes(work.status)) continue;
        this.persist(
          {
            ...work,
            status: "failed",
            pause_requested: true,
            error_code: "OWNER_PRIVACY_INTERRUPTED"
          },
          "Операция с данными прервала работу; новая попытка требует явного действия владельца"
        );
      }
    });
    this.privacySnapshots.delete(snapshot.owner_id);
  }
  fenceOwner(ownerId: string): number {
    return this.transaction(() => {
      this.sqlite
        .prepare(
          "INSERT INTO work_owner_fences(owner_id,epoch,fenced) VALUES (?,1,1) ON CONFLICT(owner_id) DO UPDATE SET epoch = epoch + 1, fenced = 1"
        )
        .run(ownerId);
      const row = this.sqlite
        .prepare("SELECT epoch FROM work_owner_fences WHERE owner_id = ?")
        .get(ownerId) as { epoch: number };
      for (const record of this.sqlite
        .prepare(
          "SELECT state_json FROM manager_work WHERE owner_id = ? AND json_extract(state_json, '$.status') NOT IN ('completed','failed','cancelled')"
        )
        .all(ownerId) as { state_json: string }[]) {
        const state = JSON.parse(record.state_json) as ManagerWork;
        state.status = "cancelled";
        state.error_code = "OWNER_QUIESCED";
        this.persist(state, "Остановлено для операции над данными владельца", {
          fencedCancellation: true
        });
      }
      this.dag.quiesce(ownerId);
      return row.epoch;
    });
  }
  releaseOwnerFence(ownerId: string, epoch: number): void {
    if (
      this.sqlite
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(ownerId)
    )
      throw new ManagerWorkConflict("OWNER_DATA_FENCED");
    if (
      !this.sqlite
        .prepare(
          "UPDATE work_owner_fences SET fenced = 0 WHERE owner_id = ? AND epoch = ? AND fenced = 1"
        )
        .run(ownerId, epoch).changes
    )
      throw new ManagerWorkConflict("STALE_OWNER_FENCE");
  }

  private transaction<T>(execute: () => T): T {
    return automationTransaction(this.sqlite, execute);
  }

  private ownerHasWorkCapacity(owner: string): boolean {
    const cap = this.ownerWorkCap?.(owner);
    if (cap === null || cap === undefined) return true;
    if (!Number.isSafeInteger(cap) || cap < 0) return false;
    const running = this.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM manager_work WHERE owner_id=? AND json_extract(state_json, '$.status')='running'"
      )
      .get(owner) as { count: number };
    return running.count < cap;
  }

  // SQLite CAS also bounds the number of active work items in the same project.
  claim(state: ManagerWork): ManagerWork | null {
    return this.transaction(() => {
      this.assertWritable(state.owner_id);
      if (this.dag.projectMode(state.project_id, state.owner_id) !== "active") return null;
      const running = (
        this.sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM manager_work WHERE project_id = ? AND json_extract(state_json, '$.status') = 'running'"
          )
          .get(state.project_id) as { count: number }
      ).count;
      const latest = this.get(state.id, state.owner_id);
      if (latest?.dag_binding) {
        const binding = latest.dag_binding;
        const graph = this.dag.get(binding.graph_id, latest.owner_id);
        if (
          !binding.bound ||
          !graph ||
          graph.project_id !== latest.project_id ||
          // A pause is a hold, not a revocation. A stale queue read must not
          // fail an untouched assignment before its owner can confirm it.
          (binding.organization_parallel &&
            graph.organization_parallel?.status === "paused" &&
            ["RESTART_REQUIRES_RESUME", "OWNER_PAUSED", "PARALLEL_TASK_FAILED"].includes(
              graph.organization_parallel.reason ?? ""
            ) &&
            Date.parse(graph.organization_parallel.expires_at) > Date.now()) ||
          graph.mode !== "active" ||
          graph.archived_at
        )
          return null;
      }
      if (
        running >= this.maxConcurrentWork ||
        !latest ||
        latest.version !== state.version ||
        latest.status !== "queued" ||
        !this.ownerHasWorkCapacity(latest.owner_id)
      )
        return null;
      let inboxUnavailable = false;
      if (
        !this.organizationWorkAllowed(latest, () => {
          inboxUnavailable = true;
        })
      ) {
        this.persist({
          ...latest,
          status: inboxUnavailable ? "blocked" : "failed",
          error_code: inboxUnavailable
            ? "ORGANIZATION_REPLACEMENT_MATERIALS_UNAVAILABLE"
            : "ORGANIZATION_DISPATCH_REVOKED"
        });
        return null;
      }
      if (
        latest.dag_binding?.organization_dispatch &&
        !this.organizationResourceAdmission(latest, {
          model_requests: 0,
          reserved_tokens: 0,
          running_work: 1
        })
      )
        return null;
      return this.persist({ ...latest, status: "running" });
    });
  }

  findRequest(projectId: string, ownerId: string, requestId: string) {
    return this.sqlite
      .prepare(
        "SELECT state_json FROM manager_work WHERE project_id = ? AND owner_id = ? AND client_request_id = ?"
      )
      .get(projectId, ownerId, requestId) as { state_json: string } | undefined;
  }

  findChatHandoff(ownerId: string, requestId: string): ManagerWork | null {
    const row = this.sqlite
      .prepare(
        "SELECT w.state_json FROM manager_work w JOIN projects p ON p.id=w.project_id " +
          "WHERE w.owner_id=? AND p.owner_id=? AND w.client_request_id=? " +
          "AND json_extract(w.state_json,'$.chat_source.chat_id') IS NOT NULL"
      )
      .get(ownerId, ownerId, requestId) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as ManagerWork) : null;
  }

  create(
    projectId: string,
    ownerId: string,
    actorId: string,
    request: CreateManagerWork,
    dormant = false,
    dagBinding?: ManagerWork["dag_binding"],
    supplierHandoff?: ManagerWork["supplier_handoff"],
    driveMaterial?: VerifiedDriveMaterial,
    chatSnapshot?: WorkInputSnapshot
  ): ManagerWork | null {
    return this.transaction(() =>
      this.createAccepted(
        projectId,
        ownerId,
        actorId,
        request,
        dormant,
        dagBinding,
        supplierHandoff,
        driveMaterial,
        chatSnapshot
      )
    );
  }

  private createAccepted(
    projectId: string,
    ownerId: string,
    actorId: string,
    request: CreateManagerWork,
    dormant: boolean,
    dagBinding?: ManagerWork["dag_binding"],
    supplierHandoff?: ManagerWork["supplier_handoff"],
    driveMaterial?: VerifiedDriveMaterial,
    chatSnapshot?: WorkInputSnapshot
  ): ManagerWork | null {
    this.assertWritable(ownerId);
    if (
      request.client_request_id.startsWith("org-dispatch:") !==
      Boolean(dagBinding?.organization_dispatch)
    )
      throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REQUIRED");
    if (dagBinding?.organization_communication && !dagBinding.organization_dispatch)
      throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REQUIRED");
    if (
      dagBinding?.organization_dispatch &&
      (!dormant || !dagBinding.task_only || dagBinding.bound)
    )
      throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REQUIRED");
    const mode = this.dag.projectMode(projectId, ownerId);
    if (mode === "cancelled") throw new ManagerWorkConflict("PROJECT_CANCELLED");
    if (
      !this.sqlite
        .prepare(
          "SELECT id FROM projects WHERE id = ? AND owner_id = ? AND status IN ('DRAFT','ACTIVE')"
        )
        .get(projectId, ownerId)
    )
      return null;
    const existing = this.findRequest(projectId, ownerId, request.client_request_id);
    if (existing) {
      const state = JSON.parse(existing.state_json) as ManagerWork;
      if (
        JSON.stringify(state.request) !== JSON.stringify(request) ||
        state.actor_id !== actorId ||
        JSON.stringify(state.supplier_handoff) !== JSON.stringify(supplierHandoff) ||
        JSON.stringify(state.chat_source) !== JSON.stringify(chatSnapshot?.source) ||
        JSON.stringify(state.revision_source) !== JSON.stringify(chatSnapshot?.revision)
      )
        throw new ManagerWorkConflict("IDEMPOTENCY_CONFLICT");
      return state;
    }
    if (request.drive_source) {
      if (!driveMaterial) throw new ManagerWorkConflict("WORK_DRIVE_MATERIAL_REQUIRED");
      const { id, sha256, source_version, connection_id } = driveMaterial.source;
      const ref = request.drive_source;
      if (
        id !== ref.id ||
        sha256 !== ref.sha256 ||
        source_version !== ref.source_version ||
        connection_id !== ref.connection_id
      )
        throw new ManagerWorkConflict("WORK_DRIVE_SOURCE_CHANGED");
      driveMaterial.assertCurrent();
    }
    const outstanding = this.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM manager_work WHERE project_id = ? AND owner_id = ? AND json_extract(state_json, '$.status') NOT IN ('completed', 'failed', 'cancelled')"
      )
      .get(projectId, ownerId) as { count: number };
    if (outstanding.count >= 50) throw new ManagerWorkConflict("WORK_QUEUE_LIMIT");
    // Activation, accepted materials and all Work snapshots are one transaction.
    // Queue/fence/snapshot failures cannot leave a draft partially activated.
    this.sqlite
      .prepare("UPDATE projects SET status='ACTIVE' WHERE id=? AND owner_id=? AND status='DRAFT'")
      .run(projectId, ownerId);
    const at = new Date().toISOString();
    const materials = dagBinding?.task_only
      ? null
      : chatSnapshot?.revision
        ? chatSnapshot.priorMaterials
        : new ProjectStore(this.sqlite).getMaterials(projectId, ownerId);
    if (supplierHandoff && materials?.version !== supplierHandoff.materials_version)
      throw new ManagerWorkConflict("STALE_SUPPLIER_MATERIALS");
    const attachments = [...(materials?.attachments ?? [])];
    if (driveMaterial) {
      const match = attachments.find((file) => file.name === driveMaterial.attachment.name);
      if (match && match.content !== driveMaterial.attachment.content)
        throw new ManagerWorkConflict("WORK_DRIVE_NAME_CONFLICT");
      if (!match) attachments.push(driveMaterial.attachment);
      if (!isValidChatAttachments(attachments))
        throw new ManagerWorkConflict("WORK_DRIVE_MATERIAL_LIMIT");
    }
    if (chatSnapshot) {
      for (const file of chatSnapshot.attachments) {
        const existing = attachments.find(({ name }) => name === file.name);
        if (
          existing &&
          (existing.content !== file.content || existing.source_type !== file.source_type)
        )
          throw new ManagerWorkConflict("WORK_CHAT_MATERIAL_CONFLICT");
        if (!existing) attachments.push(file);
      }
      if (!isValidChatAttachments(attachments))
        throw new ManagerWorkConflict("WORK_CHAT_MATERIAL_LIMIT");
    }
    const rules =
      request.output_contract?.kind === "supplier_comparison"
        ? this.correctionRules
            .active(projectId, ownerId)
            .map(({ id, name, instructions, version, enabled }) => ({
              id,
              name,
              instructions,
              version,
              enabled
            }))
        : [];
    const state: ManagerWork = {
      id: randomUUID(),
      project_id: projectId,
      owner_id: ownerId,
      actor_id: actorId,
      ...(dagBinding ? { dag_binding: dagBinding } : {}),
      request,
      ...(supplierHandoff ? { supplier_handoff: supplierHandoff } : {}),
      ...(chatSnapshot?.source ? { chat_source: chatSnapshot.source } : {}),
      ...(chatSnapshot?.revision ? { revision_source: chatSnapshot.revision } : {}),
      ...(rules.length ? { correction_rules: rules } : {}),
      ...(driveMaterial || materials?.instructions || attachments.length
        ? {
            materials: {
              ...(materials ? { version: materials.version } : {}),
              instructions: materials?.instructions ?? "",
              attachments,
              ...(driveMaterial ? { drive_source: driveMaterial.source } : {})
            }
          }
        : {}),
      ...(!dagBinding?.task_only
        ? { memory_snapshot: this.memory.snapshot(projectId, ownerId) }
        : {}),
      status: dormant || mode === "paused" ? "paused" : "queued",
      ...(!dormant && mode !== "paused" ? { queued_since: at } : {}),
      stage: "plan",
      version: 1,
      pause_requested: false,
      approved: false,
      inflight_run_id: null,
      model_requests: 0,
      reserved_input_tokens: 0,
      reserved_output_tokens: 0,
      plan: null,
      draft: null,
      review: null,
      confirmation_id: null,
      error_code: null,
      events: [{ sequence: 1, stage: "plan", message: "Задача принята", at }],
      created_at: at,
      updated_at: at
    };
    this.sqlite
      .prepare(
        "INSERT INTO manager_work (id, project_id, owner_id, client_request_id, version, state_json) VALUES (?, ?, ?, ?, 1, ?)"
      )
      .run(state.id, projectId, ownerId, request.client_request_id, JSON.stringify(state));
    if (!dagBinding?.task_only)
      this.skills.captureWork(state.id, projectId, ownerId, dagBinding?.graph_id);
    this.runtime.checkpoint(state);
    return state;
  }

  get(id: string, ownerId: string): ManagerWork | null {
    const row = this.sqlite
      .prepare(
        "SELECT w.state_json FROM manager_work w JOIN projects p ON p.id = w.project_id WHERE w.id = ? AND w.owner_id = ? AND p.owner_id = ?"
      )
      .get(id, ownerId, ownerId) as { state_json: string } | undefined;
    return row ? (JSON.parse(row.state_json) as ManagerWork) : null;
  }

  list(projectId: string, ownerId: string): ManagerWork[] {
    return (
      this.sqlite
        .prepare(
          `SELECT w.state_json FROM manager_work w JOIN projects p ON p.id = w.project_id
           WHERE w.project_id = ? AND w.owner_id = ? AND p.owner_id = ?
           ORDER BY CASE WHEN json_extract(w.state_json, '$.status') NOT IN ('completed', 'failed', 'cancelled') THEN 0 ELSE 1 END, w.rowid DESC LIMIT 80`
        )
        .all(projectId, ownerId, ownerId) as { state_json: string }[]
    ).map((row) => JSON.parse(row.state_json) as ManagerWork);
  }

  /** A stop can be interrupted after the graph fence but before child checkpoints. */
  interruptedCancellations(): Array<{ id: string; owner_id: string }> {
    return this.sqlite
      .prepare(
        `SELECT w.id, w.owner_id FROM manager_work w
       JOIN work_dags d ON d.id = json_extract(w.state_json, '$.dag_binding.graph_id')
       AND d.project_id = w.project_id AND d.owner_id = w.owner_id
       WHERE json_extract(d.state_json, '$.mode') = 'cancelled'
       AND json_extract(w.state_json, '$.status') IN ('queued','paused','blocked','awaiting_approval')
       AND json_extract(w.state_json, '$.dag_binding.bound') = 1`
      )
      .all() as Array<{ id: string; owner_id: string }>;
  }

  liveWorkCount(): number {
    return (
      this.sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM manager_work w
           WHERE json_extract(w.state_json, '$.status') IN ('queued','running','awaiting_approval')
           AND NOT (json_extract(w.state_json, '$.status') = 'queued' AND ${parallelQueueHold})`
        )
        .get() as { count: number }
    ).count;
  }

  pending(): ManagerWork[] {
    // Apply admission boundaries before the bounded window. Otherwise a full
    // window of tasks claim() must reject can hide all eligible work forever.
    const query = this.sqlite.prepare(
      `SELECT w.rowid AS queue_rowid, w.state_json FROM manager_work w
           WHERE w.rowid>? AND json_extract(w.state_json, '$.status') = 'queued' AND NOT ${parallelQueueHold}
           AND (SELECT COUNT(*) FROM manager_work r WHERE r.project_id = w.project_id
             AND json_extract(r.state_json, '$.status') = 'running') < ?
           AND NOT EXISTS (SELECT 1 FROM work_owner_fences f WHERE f.owner_id = w.owner_id AND f.fenced = 1)
           AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id = w.owner_id AND l.state <> 'active')
           AND NOT EXISTS (SELECT 1 FROM work_project_controls c WHERE c.project_id = w.project_id AND c.owner_id = w.owner_id AND c.mode <> 'active')
           AND (json_extract(w.state_json, '$.dag_binding') IS NULL OR (
             json_extract(w.state_json, '$.dag_binding.bound') = 1
             AND EXISTS (SELECT 1 FROM work_dags d
               WHERE d.id = json_extract(w.state_json, '$.dag_binding.graph_id')
               AND d.project_id = w.project_id AND d.owner_id = w.owner_id
               AND json_extract(d.state_json, '$.mode') = 'active'
               AND json_extract(d.state_json, '$.archived_at') IS NULL)))
           ORDER BY w.rowid LIMIT 50`
    );
    const result: ManagerWork[] = [];
    const eligible = new Map<string, boolean>();
    let cursor = 0;
    // Skip a saturated owner's entire queue rather than letting the first
    // 50 blocked items starve other owners. claim() always rechecks.
    while (result.length < 50) {
      const rows = query.all(cursor, this.maxConcurrentWork) as Array<{
        queue_rowid: number;
        state_json: string;
      }>;
      if (!rows.length) break;
      for (const row of rows) {
        cursor = row.queue_rowid;
        const state = JSON.parse(row.state_json) as ManagerWork;
        if (!eligible.has(state.owner_id))
          eligible.set(state.owner_id, this.ownerHasWorkCapacity(state.owner_id));
        if (eligible.get(state.owner_id)) result.push(state);
        if (result.length === 50) break;
      }
      if (rows.length < 50) break;
    }
    return result;
  }

  save(state: ManagerWork, message?: string): ManagerWork {
    return this.transaction(() => this.persist(state, message));
  }

  private persist(
    state: ManagerWork,
    message?: string,
    options: { fencedCancellation?: boolean; includeDraft?: boolean } = {}
  ): ManagerWork {
    if (!options.fencedCancellation) this.assertWritable(state.owner_id);
    const previous = this.get(state.id, state.owner_id);
    if (previous?.dag_binding?.organization_dispatch) {
      const expected = previous.dag_binding;
      const actual = state.dag_binding;
      if (
        !actual ||
        JSON.stringify({ ...expected, bound: false }) !==
          JSON.stringify({ ...actual, bound: false }) ||
        (expected.bound && !actual.bound) ||
        JSON.stringify(previous.request) !== JSON.stringify(state.request) ||
        (expected.bound && JSON.stringify(previous.materials) !== JSON.stringify(state.materials))
      )
        throw new ManagerWorkConflict("ORGANIZATION_COMMUNICATION_CONFLICT");
    }
    if (previous?.dag_binding?.organization_dispatch) {
      const requests = state.model_requests - previous.model_requests;
      const input = state.reserved_input_tokens - previous.reserved_input_tokens;
      const output = state.reserved_output_tokens - previous.reserved_output_tokens;
      if ([requests, input, output].some((n) => !Number.isSafeInteger(n) || n < 0))
        throw new ManagerWorkConflict("ORGANIZATION_RESOURCE_COUNTER_INVALID");
      if (requests || input || output) {
        if (previous.version !== state.version || !this.organizationWorkAllowed(previous))
          throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REVOKED");
        if (
          !this.organizationResourceAdmission(previous, {
            model_requests: requests,
            reserved_tokens: input + output,
            running_work: 0
          })
        )
          throw new ManagerWorkConflict("ORGANIZATION_RESOURCE_LIMIT_EXCEEDED");
      }
    }
    const next = structuredClone(state);
    next.version++;
    next.updated_at = new Date().toISOString();
    // A marker is written on the actual state transition, never inferred
    // from created_at/updated_at on old records or a dormant child's pause.
    const phases = [
      [next.status === "queued", "queued", "queued_since", "queue_ms"],
      [next.status === "paused" && next.pause_requested, "paused", "paused_since", "pause_ms"],
      [next.status === "awaiting_approval", "awaiting_approval", "approval_since", "await_owner_ms"]
    ] as const;
    const previousStatus = phases.some(([open, , marker]) => open && next[marker] === undefined)
      ? this.get(state.id, state.owner_id)?.status
      : undefined;
    for (const [open, status, marker, total] of phases) {
      if (open) {
        if (next[marker] === undefined && previousStatus !== status) next[marker] = next.updated_at;
        continue;
      }
      const since = next[marker];
      if (since === undefined) continue;
      delete next[marker];
      const elapsed = Date.parse(next.updated_at) - Date.parse(since);
      const accumulated = (next.measured_timing?.[total] ?? 0) + elapsed;
      if (elapsed >= 0 && Number.isSafeInteger(accumulated))
        next.measured_timing = { ...next.measured_timing, [total]: accumulated };
    }
    if (message)
      next.events.push({
        sequence: next.events.length + 1,
        stage: next.stage,
        message,
        at: next.updated_at
      });
    const result = this.sqlite
      .prepare(
        "UPDATE manager_work SET version = ?, state_json = ? WHERE id = ? AND owner_id = ? AND version = ?"
      )
      .run(next.version, JSON.stringify(next), state.id, state.owner_id, state.version);
    if (Number(result.changes) !== 1) throw new ManagerWorkConflict("STALE_EXECUTION");
    this.runtime.checkpoint(next, options);
    return next;
  }

  // Internal child runs start as running and have no chat messages. The existing
  // chat dispatcher cannot claim them; all model usage shares the project ledger.
  createModelRun(state: ManagerWork): string {
    return this.transaction(() => {
      this.assertWritable(state.owner_id);
      const latest = this.get(state.id, state.owner_id);
      if (
        !latest ||
        latest.version !== state.version ||
        latest.status !== "running" ||
        latest.inflight_run_id
      )
        throw new ManagerWorkConflict("STALE_EXECUTION");
      if (!this.organizationWorkAllowed(latest))
        throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REVOKED");
      const chat = this.sqlite
        .prepare("SELECT id FROM chats WHERE project_id = ? AND kind = 'main'")
        .get(state.project_id) as { id: string } | undefined;
      if (!chat) throw new Error("PROJECT_CHAT_MISSING");
      const id = randomUUID(),
        at = new Date().toISOString();
      this.sqlite
        .prepare(
          "INSERT INTO runs (id, project_id, chat_id, status, created_at, updated_at) VALUES (?, ?, ?, 'running', ?, ?)"
        )
        .run(id, state.project_id, chat.id, at, at);
      const next = { ...latest, inflight_run_id: id };
      delete next.output_checkpoint;
      this.persist(next);
      return id;
    });
  }

  /** Aggregate retained durable Work counters across all projects, versions
   * and attempts of this organization. Reassignments charge the actual actor.
   * Reserved tokens deliberately remain conservative, not provider usage. */
  /** Durable occupied slots, including queued work and pending approvals.
   * Scope by the owner, team and original/reassigned participant. */
  organizationActiveSlots(owner: string, org: StarsOrganization): Map<string, number> {
    this.assertWritable(owner);
    const rows = this.sqlite
      .prepare(
        `SELECT COALESCE(json_extract(w.state_json,'$.dag_binding.organization_reassignment.participant_id'),
          json_extract(a.value,'$.participant_id')) AS participant_id, COUNT(*) AS count
       FROM manager_work w JOIN work_dags d ON d.id=json_extract(w.state_json,'$.dag_binding.graph_id')
         AND d.owner_id=w.owner_id AND d.project_id=w.project_id
       JOIN json_each(d.state_json,'$.organization_stage.assignments') a
         ON json_extract(a.value,'$.node_id')=json_extract(w.state_json,'$.dag_binding.node_id')
       WHERE w.owner_id=? AND json_extract(d.state_json,'$.organization_stage.team_scope')=?
         AND json_extract(w.state_json,'$.dag_binding.organization_dispatch')=1
         AND json_extract(w.state_json,'$.status') IN ('queued','running','awaiting_approval')
       GROUP BY participant_id`
      )
      .all(owner, org.team_scope) as Array<{ participant_id: string; count: number }>;
    const slots = new Map<string, number>();
    for (const row of rows) {
      if (
        typeof row.participant_id !== "string" ||
        !Number.isSafeInteger(row.count) ||
        row.count < 0
      )
        throw new ManagerWorkConflict("ORGANIZATION_RESOURCE_COUNTER_INVALID");
      slots.set(row.participant_id, row.count);
    }
    return slots;
  }

  organizationResourceUsage(owner: string, org: StarsOrganization): OrganizationResourceUsage {
    this.assertWritable(owner);
    const zero = (): OrganizationResourceCounters => ({
      model_requests: 0,
      reserved_input_tokens: 0,
      reserved_output_tokens: 0,
      running_work: 0,
      retained_work: 0
    });
    const usage = zero();
    const byParticipant = new Map<string, OrganizationResourceCounters>();
    const rows = this.sqlite
      .prepare(
        `SELECT COALESCE(json_extract(w.state_json,'$.dag_binding.organization_reassignment.participant_id'),
          json_extract(a.value,'$.participant_id')) AS participant_id,
        COALESCE(SUM(json_extract(w.state_json,'$.model_requests')),0) AS model_requests,
        COALESCE(SUM(json_extract(w.state_json,'$.reserved_input_tokens')),0) AS reserved_input_tokens,
        COALESCE(SUM(json_extract(w.state_json,'$.reserved_output_tokens')),0) AS reserved_output_tokens,
        SUM(CASE WHEN json_extract(w.state_json,'$.status')='running' THEN 1 ELSE 0 END) AS running_work,
        COUNT(*) AS retained_work
       FROM manager_work w JOIN work_dags d ON d.id=json_extract(w.state_json,'$.dag_binding.graph_id')
         AND d.owner_id=w.owner_id AND d.project_id=w.project_id
       JOIN json_each(d.state_json,'$.organization_stage.assignments') a
         ON json_extract(a.value,'$.node_id')=json_extract(w.state_json,'$.dag_binding.node_id')
       WHERE w.owner_id=? AND json_extract(d.state_json,'$.organization_stage.team_scope')=?
         AND json_extract(w.state_json,'$.dag_binding.organization_dispatch')=1
       GROUP BY participant_id`
      )
      .all(owner, org.team_scope) as Array<
      OrganizationResourceCounters & { participant_id: string }
    >;
    for (const row of rows) {
      const { participant_id, ...counters } = row;
      if (
        typeof participant_id !== "string" ||
        Object.values(counters).some((n) => !Number.isSafeInteger(n) || n < 0)
      )
        throw new ManagerWorkConflict("ORGANIZATION_RESOURCE_COUNTER_INVALID");
      byParticipant.set(participant_id, counters);
      for (const key of [
        "model_requests",
        "reserved_input_tokens",
        "reserved_output_tokens",
        "running_work",
        "retained_work"
      ] as const) {
        usage[key] += counters[key];
        if (!Number.isSafeInteger(usage[key]))
          throw new ManagerWorkConflict("ORGANIZATION_RESOURCE_COUNTER_INVALID");
      }
    }
    const participants = new Set([
      ...org.configuration.participants.map((p) => p.id),
      ...byParticipant.keys()
    ]);
    return {
      organization_version: org.version,
      accounting_scope: "retained_work",
      limits: org.configuration.resource_limits ?? null,
      usage,
      participants: [...participants].sort().map((participant_id) => ({
        participant_id,
        limits:
          org.configuration.participants.find((p) => p.id === participant_id)?.resource_limits ??
          null,
        usage: byParticipant.get(participant_id) ?? zero()
      }))
    };
  }

  private organizationResourceAdmission(
    work: ManagerWork,
    delta: {
      model_requests: number;
      reserved_tokens: number;
      running_work: number;
    }
  ): boolean {
    const binding = work.dag_binding;
    const graph = binding && this.dag.get(binding.graph_id, work.owner_id);
    const stage = graph?.organization_stage;
    const assigned = stage?.assignments.find((a) => a.node_id === binding?.node_id);
    if (!stage || !binding || !assigned) return false;
    const org = new StarsOrgStore(this.sqlite).organization(stage.team_scope, work.owner_id);
    if (!org || org.version !== stage.organization_version) return false;
    const participantId =
      binding.organization_reassignment?.participant_id ?? assigned.participant_id;
    const participant = org.configuration.participants.find((p) => p.id === participantId);
    if (!participant) return false;
    if (!org.configuration.resource_limits && !participant.resource_limits) return true;
    const snapshot = this.organizationResourceUsage(work.owner_id, org);
    const current = snapshot.participants.find((p) => p.participant_id === participantId);
    const fits = (limits: OrganizationResourceLimits | null, used: OrganizationResourceCounters) =>
      (!delta.model_requests ||
        used.model_requests + delta.model_requests <= (limits?.max_model_requests ?? Infinity)) &&
      (!delta.reserved_tokens ||
        used.reserved_input_tokens + used.reserved_output_tokens + delta.reserved_tokens <=
          (limits?.max_reserved_tokens ?? Infinity)) &&
      (!delta.running_work ||
        used.running_work + delta.running_work <= (limits?.max_concurrent_work ?? Infinity));
    return Boolean(
      current && fits(snapshot.limits, snapshot.usage) && fits(current.limits, current.usage)
    );
  }

  /** Recheck the durable assignment fence at every execution boundary. */
  organizationWorkAllowed(work: ManagerWork, onUnavailableInbox?: () => void): boolean {
    const binding = work.dag_binding;
    const graph = binding && this.dag.get(binding.graph_id, work.owner_id);
    if (!binding?.organization_dispatch)
      return (
        !graph?.organization_stage &&
        !graph?.client_request_id.startsWith("org-stage:") &&
        !work.request.client_request_id.startsWith("org-dispatch:")
      );
    const stage = graph?.organization_stage;
    if (
      !graph ||
      !stage ||
      !binding.bound ||
      !binding.task_only ||
      graph.project_id !== work.project_id ||
      graph.archived_at ||
      graph.mode !== "active" ||
      this.dag.projectMode(work.project_id, work.owner_id) !== "active" ||
      work.actor_id !== work.owner_id ||
      !work.request.client_request_id.startsWith("org-dispatch:") ||
      ![1, 2].includes(binding.attempt)
    )
      return false;
    const node = graph.nodes.find((n) => n.id === binding.node_id);
    if (
      !node ||
      !stage.assignments.some(
        (assigned) =>
          assigned.node_id === node.id && Number(assigned.effective_autonomy_ceiling.slice(1)) >= 2
      ) ||
      (node.depends_on.length &&
        !binding.organization_parallel &&
        !binding.organization_quality &&
        !binding.organization_quality_revision &&
        (node.depends_on.length !== 1 ||
          node.organization_wait?.status !== "dispatched" ||
          !node.organization_wait.reply_sequence ||
          !binding.organization_communication?.inbox_sequences.includes(
            node.organization_wait.reply_sequence
          ) ||
          node.depends_on[0] !== node.organization_wait.source_node_id ||
          !this.organizationSourceCompleted(graph, node.organization_wait.source_node_id))) ||
      node.attempts.length !== binding.attempt ||
      node.attempts.at(-1)?.work_id !== work.id ||
      node.attempts.at(-1)?.number !== binding.attempt ||
      node.status === "cancelled" ||
      node.goal !== work.request.goal
    )
      return false;
    const quality = binding.organization_quality;
    if (quality) {
      if (
        binding.attempt !== 1 ||
        graph.organization_parallel ||
        node.organization_wait ||
        binding.organization_reassignment ||
        binding.organization_management ||
        binding.organization_delegated_by ||
        binding.organization_communication?.inbox_sequences.length ||
        binding.organization_communication?.recipient_assignment_ids.length ||
        JSON.stringify(node.attempts[0]?.organization_quality) !== JSON.stringify(quality) ||
        JSON.stringify(node.attempts[0]?.source_artifact_ids) !==
          JSON.stringify(quality.artifact_refs.map((a) => a.id))
      )
        return false;
      try {
        this.organizationQualityEvidence(graph, node.id, quality);
      } catch (error) {
        if (error instanceof ManagerWorkConflict) return false;
        throw error;
      }
    } else if (node.attempts[0]?.organization_quality) return false;
    const revision = binding.organization_quality_revision;
    if (revision) {
      if (
        binding.attempt !== 1 ||
        graph.organization_parallel ||
        node.organization_wait ||
        binding.organization_quality ||
        binding.organization_reassignment ||
        binding.organization_management ||
        binding.organization_delegated_by ||
        binding.organization_communication?.inbox_sequences.length ||
        binding.organization_communication?.recipient_assignment_ids.length ||
        JSON.stringify(node.attempts[0]?.organization_quality_revision) !== JSON.stringify(revision)
      )
        return false;
      try {
        const evidence = this.organizationRevisionEvidence(graph, node.id, revision);
        if (
          JSON.stringify(node.attempts[0]?.source_artifact_ids) !==
          JSON.stringify([
            ...evidence.original.map((a) => a.artifact_id),
            revision.report_artifact_id
          ])
        )
          return false;
      } catch (error) {
        if (error instanceof ManagerWorkConflict) return false;
        throw error;
      }
    } else if (node.attempts[0]?.organization_quality_revision) return false;
    const batch = binding.organization_parallel;
    if (batch) {
      const grant = graph.organization_parallel;
      const policy = new PolicyStore(this.sqlite).getProfile(work.project_id);
      if (
        !grant ||
        // A queue pause lets only already claimed tasks finish. All normal
        // policy, expiry and evidence checks still apply to every stage.
        (grant.status !== "running" &&
          !(
            grant.status === "paused" &&
            ((["OWNER_PAUSED", "PARALLEL_TASK_FAILED"].includes(grant.reason ?? "") &&
              work.status === "running") ||
              // A replacement may enter the held queue, never claim a slot
              // until the owner confirms the graph again.
              (binding.attempt === 2 &&
                binding.organization_reassignment &&
                work.status === "paused" &&
                !work.model_requests &&
                !work.inflight_run_id &&
                ["OWNER_PAUSED", "PARALLEL_TASK_FAILED", "RESTART_REQUIRES_RESUME"].includes(
                  grant.reason ?? ""
                )))
          )) ||
        !grant.node_ids.includes(node.id) ||
        grant.policy_version !== batch.policy_version ||
        policy?.version !== batch.policy_version ||
        Number(policy.base_level.slice(1)) < 4 ||
        !policy.grants.some(
          (g) => g.capability_id === "agent.manage" && ["AUTONOMOUS", "FULL"].includes(g.mode)
        ) ||
        Date.parse(grant.expires_at) <= Date.now() ||
        (binding.attempt === 2 && !binding.organization_reassignment) ||
        binding.organization_management ||
        binding.organization_delegated_by ||
        (!binding.organization_reassignment &&
          binding.organization_communication?.inbox_sequences.length) ||
        binding.organization_communication?.recipient_assignment_ids.length ||
        JSON.stringify(node.attempts.at(-1)?.source_artifact_ids) !==
          JSON.stringify(batch.dependency_artifact_ids)
      )
        return false;
      try {
        const ids = this.organizationParallelEvidence(graph, node.id).map((a) => a.artifact_id);
        if (JSON.stringify(ids) !== JSON.stringify(batch.dependency_artifact_ids)) return false;
      } catch (error) {
        if (error instanceof ManagerWorkConflict) return false;
        throw error;
      }
    } else if (graph.organization_parallel) return false;
    const reassignment = binding.organization_reassignment;
    if (binding.attempt === 2) {
      const first = node.attempts[0];
      const prior = first && this.get(first.work_id, work.owner_id);
      const original = stage.assignments.find((a) => a.node_id === node.id);
      if (
        !reassignment ||
        !original ||
        !prior ||
        prior.status !== "failed" ||
        prior.dag_binding?.graph_id !== graph.id ||
        prior.dag_binding.node_id !== node.id ||
        prior.dag_binding.attempt !== 1 ||
        reassignment.previous_work_id !== prior.id ||
        JSON.stringify(node.attempts[1]?.organization_reassignment) !==
          JSON.stringify(reassignment) ||
        reassignment.participant_id === original.participant_id ||
        Number(reassignment.effective_autonomy_ceiling.slice(1)) < 2 ||
        Number(reassignment.effective_autonomy_ceiling.slice(1)) >
          Number(original.effective_autonomy_ceiling.slice(1)) ||
        node.depends_on.length ||
        node.organization_wait ||
        binding.organization_management ||
        binding.organization_delegated_by ||
        binding.organization_communication?.recipient_assignment_ids.length
      )
        return false;
      const snapshot = new StarsOrgStore(this.sqlite).organization(
        stage.team_scope,
        work.owner_id,
        stage.organization_version
      );
      const from = snapshot?.configuration.assignments.find((a) => a.id === original.assignment_id);
      const to = snapshot?.configuration.assignments.find(
        (a) => a.id === reassignment.assignment_id
      );
      const person = snapshot?.configuration.participants.find(
        (p) => p.id === reassignment.participant_id
      );
      if (
        !snapshot ||
        !from ||
        !to ||
        !person ||
        person.kind !== "agent" ||
        to.participant_id !== person.id ||
        from.role !== "executor" ||
        to.role !== "executor" ||
        !from.manager_assignment_id ||
        from.manager_assignment_id !== to.manager_assignment_id ||
        from.department_id !== to.department_id ||
        (to.status ?? "active") !== "active" ||
        (person.status ?? "active") !== "active"
      )
        return false;
      const sequences = binding.organization_communication?.inbox_sequences ?? [];
      if (sequences.length) {
        try {
          const inbox = this.organizationInbox(
            work.owner_id,
            snapshot,
            to.id,
            person.id,
            sequences
          );
          const evidence = this.organizationInboxArtifacts(work.owner_id, work.project_id, inbox);
          const frozen = JSON.parse(work.materials?.instructions ?? "{}") as {
            communication?: { verified_artifacts?: unknown };
          };
          if (
            JSON.stringify(frozen.communication?.verified_artifacts) !== JSON.stringify(evidence)
          ) {
            onUnavailableInbox?.();
            return false;
          }
        } catch (error) {
          if (error instanceof ManagerWorkConflict || error instanceof SyntaxError) {
            onUnavailableInbox?.();
            return false;
          }
          throw error;
        }
      }
    } else if (reassignment || node.attempts[0]?.organization_reassignment) return false;
    const delegated = binding.organization_delegated_by;
    if (delegated?.policy_version !== undefined) {
      const coordination = graph.organization_coordination;
      const policy = new PolicyStore(this.sqlite).getProfile(work.project_id);
      if (
        !coordination ||
        coordination.manager_work_id !== delegated.work_id ||
        coordination.policy_version !== delegated.policy_version ||
        !coordination.target_node_ids.includes(node.id) ||
        (coordination.status !== "armed" &&
          (!coordination.work_ids?.includes(work.id) ||
            coordination.artifact_sha256 !== delegated.artifact_sha256)) ||
        policy?.version !== delegated.policy_version ||
        Number(policy.base_level.slice(1)) < 4 ||
        !policy.grants.some(
          (g) => g.capability_id === "agent.manage" && ["AUTONOMOUS", "FULL"].includes(g.mode)
        )
      )
        return false;
    }
    const planRow = this.sqlite
      .prepare(
        `SELECT p.state_json FROM stars_organization_task_plans p
           WHERE p.owner_id=? AND p.team_scope=? AND p.id=? AND p.version=?
           AND p.organization_version=?
           AND (SELECT MAX(s.version) FROM stars_org_snapshots s
             WHERE s.owner_id=p.owner_id AND s.team_scope=p.team_scope)=?`
      )
      .get(
        work.owner_id,
        stage.team_scope,
        stage.plan_id,
        stage.plan_version,
        stage.organization_version,
        stage.organization_version
      ) as { state_json: string } | undefined;
    if (!planRow) return false;
    const plan = JSON.parse(planRow.state_json) as OrganizationTaskPlan;
    const cycleRuleId = plan.manager_origin?.cycle_rule_id;
    if (cycleRuleId) {
      const row = this.sqlite
        .prepare(
          "SELECT state_json FROM stars_proactive_rules WHERE owner_id=? AND team_scope=? AND id=? AND status='completed'"
        )
        .get(work.owner_id, stage.team_scope, cycleRuleId) as { state_json: string } | undefined;
      if (!row) return false;
      const rule = JSON.parse(row.state_json) as StarsProactiveRule;
      const grant = rule.input.automatic_evaluation;
      const cycle = grant?.autonomous_cycle;
      const receipt = rule.action_history?.at(-1);
      const policy = new PolicyStore(this.sqlite).getProfile(work.project_id);
      if (
        !grant ||
        !cycle?.execute_tasks ||
        rule.autonomous_cycle?.phase !== "executing" ||
        rule.organization_version !== stage.organization_version ||
        grant.project_id !== work.project_id ||
        Date.parse(grant.expires_at) <= Date.now() ||
        policy?.version !== grant.expected_policy_version ||
        Number(policy.base_level.slice(1)) < 4 ||
        !policy.grants.some(
          (g) => g.capability_id === "agent.manage" && ["AUTONOMOUS", "FULL"].includes(g.mode)
        ) ||
        !receipt?.automatic_cycle ||
        receipt.task_plan?.plan_id !== plan.id ||
        receipt.task_plan?.graph_id !== graph.id ||
        receipt.request.work_id !== plan.manager_origin?.work_id ||
        receipt.request.artifact_sha256 !== plan.manager_origin?.artifact_sha256 ||
        !binding.organization_parallel ||
        binding.organization_parallel.policy_version !== grant.expected_policy_version ||
        !stage.assignments.some(
          (a) => a.node_id === node.id && cycle.candidate_assignment_ids.includes(a.assignment_id)
        )
      )
        return false;
    }
    const meetingTurn = plan.meeting_turn_origin;
    if (JSON.stringify(meetingTurn) !== JSON.stringify(binding.organization_meeting_turn))
      return false;
    if (meetingTurn) {
      if (
        plan.initiative_origin ||
        meetingTurn.project_id !== work.project_id ||
        node.id !== (meetingTurn.resolution ? "resolve" : "speak") ||
        binding.attempt !== 1 ||
        binding.organization_parallel ||
        binding.organization_reassignment ||
        binding.organization_quality ||
        binding.organization_quality_revision ||
        binding.organization_management ||
        binding.organization_task_creation ||
        binding.organization_delegated_by ||
        binding.organization_communication?.inbox_sequences.length ||
        binding.organization_communication?.recipient_assignment_ids.length ||
        !stage.assignments.some(
          (a) =>
            a.node_id === node.id &&
            a.assignment_id === meetingTurn.assignment_id &&
            a.participant_id === meetingTurn.participant_id
        )
      )
        return false;
      const meetingRow = this.sqlite
        .prepare(
          "SELECT state_json FROM stars_organization_meetings WHERE owner_id=? AND team_scope=? AND id=? AND version=? AND organization_version=?"
        )
        .get(
          work.owner_id,
          stage.team_scope,
          meetingTurn.meeting_id,
          meetingTurn.meeting_version,
          stage.organization_version
        ) as { state_json: string } | undefined;
      if (!meetingRow) return false;
      const meeting = JSON.parse(meetingRow.state_json) as OrganizationMeeting;
      const round = meeting.automatic_round;
      if (meetingTurn.automatic_round) {
        const auto = meetingTurn.automatic_round;
        const policy = new PolicyStore(this.sqlite).getProfile(work.project_id);
        if (
          !round ||
          round.status !== "running" ||
          round.id !== auto.id ||
          round.authorized_by !== work.owner_id ||
          round.completed_turns !== auto.step ||
          round.input.project_id !== work.project_id ||
          round.input.assignment_ids[auto.step % round.input.assignment_ids.length] !==
            meetingTurn.assignment_id ||
          auto.step >= round.input.assignment_ids.length * round.input.rounds ||
          Date.parse(round.input.expires_at) <= Date.now() ||
          auto.policy_version !== round.input.expected_policy_version ||
          policy?.version !== auto.policy_version ||
          Number(policy.base_level.slice(1)) < 4 ||
          !policy.grants.some(
            (g) => g.capability_id === "agent.manage" && ["AUTONOMOUS", "FULL"].includes(g.mode)
          ) ||
          !stage.assignments.some(
            (a) => a.node_id === node.id && Number(a.effective_autonomy_ceiling.slice(1)) >= 4
          ) ||
          (round.pending &&
            (round.pending.work_id !== work.id ||
              round.pending.graph_id !== graph.id ||
              round.pending.plan_id !== stage.plan_id))
        )
          return false;
      } else if (round?.status === "running") return false;
      if (
        meetingTurn.resolution &&
        (meetingTurn.automatic_round ||
          meeting.resolution ||
          meeting.input.report_to_assignment_id !== meetingTurn.assignment_id ||
          (round && round.input.project_id !== work.project_id) ||
          !stage.assignments.some(
            (a) => a.node_id === node.id && Number(a.effective_autonomy_ceiling.slice(1)) >= 3
          ) ||
          JSON.stringify(meetingTurn.resolution.basis_ids) !==
            JSON.stringify([
              ...meeting.protocol.claims.map((c) => c.id),
              ...meeting.protocol.objections.map((o) => o.id)
            ]))
      )
        return false;
      return (
        meeting.protocol.status === "open" &&
        meeting.protocol.digest === meetingTurn.protocol_digest &&
        (meetingTurn.resolution ||
          (meeting.input.assignment_ids.includes(meetingTurn.assignment_id) &&
            (meeting.agent_turns?.length ?? 0) < 8)) &&
        !meeting.agent_turns?.some((t) => t.project_id !== work.project_id) &&
        meetingTurn.context ===
          JSON.stringify({ agenda: meeting.input.agenda, protocol: meeting.protocol }) &&
        JSON.stringify(meetingTurn.claim_ids) ===
          JSON.stringify(meeting.protocol.claims.map((c) => c.id))
      );
    }
    const initiative = plan.initiative_origin;
    if (JSON.stringify(initiative) !== JSON.stringify(binding.organization_initiative))
      return false;
    if (!initiative) return true;
    if (
      initiative.project_id !== work.project_id ||
      binding.attempt !== 1 ||
      binding.organization_parallel ||
      binding.organization_reassignment ||
      binding.organization_quality ||
      binding.organization_quality_revision ||
      binding.organization_management ||
      binding.organization_task_creation ||
      binding.organization_delegated_by ||
      binding.organization_communication?.inbox_sequences.length ||
      binding.organization_communication?.recipient_assignment_ids.length
    )
      return false;
    if (initiative.manager_review) {
      if (
        node.id !== "review" ||
        !stage.assignments.some(
          (a) =>
            a.node_id === node.id &&
            a.assignment_id === initiative.manager_review!.manager_assignment_id &&
            Number(a.effective_autonomy_ceiling.slice(1)) >= 3
        )
      )
        return false;
      const row = this.sqlite
        .prepare(
          "SELECT state_json FROM stars_proactive_rules WHERE owner_id=? AND team_scope=? AND id=? AND version=?"
        )
        .get(work.owner_id, stage.team_scope, initiative.rule_id, initiative.rule_version) as
        { state_json: string } | undefined;
      if (!row) return false;
      const rule = JSON.parse(row.state_json) as StarsProactiveRule;
      const auto = rule.input.automatic_evaluation;
      const cycle = auto?.autonomous_cycle;
      const review = initiative.manager_review;
      if (cycle) {
        const policy = new PolicyStore(this.sqlite).getProfile(work.project_id);
        if (
          !auto ||
          rule.status !== "completed" ||
          !["awaiting_manager", "reviewing"].includes(rule.autonomous_cycle?.phase ?? "") ||
          (rule.autonomous_cycle?.review && rule.autonomous_cycle.review.work_id !== work.id) ||
          review.automatic_policy_version !== auto.expected_policy_version ||
          review.manager_assignment_id !== cycle.manager_assignment_id ||
          review.max_tasks !== cycle.max_tasks ||
          review.candidate_assignment_ids.some(
            (id) => !cycle.candidate_assignment_ids.includes(id)
          ) ||
          Date.parse(auto.expires_at) <= Date.now() ||
          policy?.version !== auto.expected_policy_version ||
          Number(policy.base_level.slice(1)) < 4 ||
          !policy.grants.some(
            (g) => g.capability_id === "agent.manage" && ["AUTONOMOUS", "FULL"].includes(g.mode)
          ) ||
          !stage.assignments.some(
            (a) => a.node_id === node.id && Number(a.effective_autonomy_ceiling.slice(1)) >= 4
          )
        )
          return false;
      } else if (review.automatic_policy_version !== undefined || review.max_tasks !== undefined)
        return false;
      try {
        const source = this.organizationInitiativeActionSource(
          work.project_id,
          work.owner_id,
          stage.team_scope,
          stage.organization_version,
          rule,
          initiative.manager_review.source_work_id,
          initiative.manager_review.source_artifact_sha256
        );
        return (
          source.origin.context === initiative.context &&
          JSON.stringify(source.origin.dynamic_evidence) ===
            JSON.stringify(initiative.dynamic_evidence) &&
          source.origin.due_at === initiative.due_at &&
          source.graph_id === initiative.manager_review.source_graph_id &&
          source.plan_id === initiative.manager_review.source_plan_id &&
          source.assignment_id === initiative.manager_review.source_assignment_id &&
          JSON.stringify(source.report) === JSON.stringify(initiative.manager_review.report)
        );
      } catch {
        return false;
      }
    }
    const ruleRow = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_proactive_rules WHERE owner_id=? AND team_scope=? AND id=? AND version=? AND status='pending_review'"
      )
      .get(work.owner_id, stage.team_scope, initiative.rule_id, initiative.rule_version) as
      { state_json: string } | undefined;
    if (!ruleRow) return false;
    const rule = JSON.parse(ruleRow.state_json) as StarsProactiveRule;
    const automatic = rule.input.automatic_evaluation;
    if (automatic) {
      const policy = new PolicyStore(this.sqlite).getProfile(work.project_id);
      if (
        initiative.automatic_policy_version !== automatic.expected_policy_version ||
        automatic.project_id !== work.project_id ||
        initiative.context !== automatic.context ||
        Date.parse(automatic.expires_at) <= Date.now() ||
        rule.recorded_count > automatic.max_runs ||
        !stage.assignments.some(
          (a) => a.node_id === node.id && Number(a.effective_autonomy_ceiling.slice(1)) >= 4
        ) ||
        policy?.version !== automatic.expected_policy_version ||
        Number(policy.base_level.slice(1)) < 4 ||
        !policy.grants.some(
          (g) => g.capability_id === "agent.manage" && ["AUTONOMOUS", "FULL"].includes(g.mode)
        )
      )
        return false;
      if (automatic.dynamic_sources) {
        try {
          const evidence = this.organizationInitiativeEvidence(
            work.project_id,
            work.owner_id,
            stage.team_scope,
            stage.organization_version,
            automatic.dynamic_sources
          );
          if (JSON.stringify(evidence) !== JSON.stringify(initiative.dynamic_evidence))
            return false;
        } catch {
          return false;
        }
      } else if (initiative.dynamic_evidence !== undefined) return false;
    } else if (
      initiative.automatic_policy_version !== undefined ||
      initiative.dynamic_evidence !== undefined
    )
      return false;
    return (
      rule.organization_version === stage.organization_version &&
      rule.occurrence?.due_at === initiative.due_at &&
      stage.assignments.some(
        (a) => a.node_id === node.id && a.assignment_id === rule.input.assignment_id
      )
    );
  }

  // A published file is not a new grant. Carry the original checks into
  // downstream steps, including handoffs through an accepted Stars bundle.
  activeStarsGrants(graph: WorkDag, roots: readonly string[]): StarsInputGrant[] | null {
    const seen = new Set<string>();
    const grants: StarsInputGrant[] = [];
    let current = graph;
    let selected = roots;
    for (;;) {
      if (
        seen.has(current.id) ||
        current.project_id !== graph.project_id ||
        current.owner_id !== graph.owner_id
      )
        return null;
      seen.add(current.id);
      const steps = new Map(current.nodes.map((item) => [item.id, item]));
      const pending = new Set(selected);
      for (const id of pending) {
        const node = steps.get(id);
        if (!node) return null;
        if (node.stars_input_grants) grants.push(...node.stars_input_grants);
        for (const dependency of node.depends_on) pending.add(dependency);
      }
      const ref = current.stars_work_files;
      if (!ref) break;
      const source = this.dag.get(ref.graph_id, graph.owner_id);
      if (!source || source.archived_at || source.mode !== "active" || !ref.files.length)
        return null;
      current = source;
      selected = ref.files.map((file) => file.node_id);
    }
    return this.starsInputsAllowed(graph.project_id, graph.owner_id, grants) ? grants : null;
  }

  // Older queued jobs only captured direct grants. Re-read the dependency
  // chain before model use and again inside the publication transaction.
  workStarsInputsAllowed(work: ManagerWork): boolean {
    const binding = work.dag_binding;
    if (!binding) return true;
    if (!this.starsInputsAllowed(work.project_id, work.owner_id, binding.stars_input_grants))
      return false;
    if (binding.organization_dispatch) return true;
    const graph = this.dag.get(binding.graph_id, work.owner_id);
    return (
      !!graph &&
      graph.project_id === work.project_id &&
      this.activeStarsGrants(graph, [binding.node_id]) !== null
    );
  }

  starsInputsAllowed(
    project: string,
    owner: string,
    grants: NonNullable<ManagerWork["dag_binding"]>["stars_input_grants"]
  ): boolean {
    if (!grants?.length) return true;
    const active = this.sqlite.prepare(
      `SELECT 1 FROM project_members member
        JOIN stars_missions mission ON mission.team_scope=member.project_id AND mission.owner_id=member.owner_id
        WHERE mission.mission_id=? AND member.project_id=? AND member.owner_id=? AND member.account_id=?
          AND member.role='editor' AND member.status='active' AND member.accepted_at=?
          AND json_extract(mission.state_json, '$.project_sharing.enabled')=1
          AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle
             WHERE owner_id=member.account_id AND state<>'active')`
    );
    return grants.every((grant) =>
      Boolean(active.get(grant.mission_id, project, owner, grant.author_id, grant.accepted_at))
    );
  }

  withOrganizationPlan<T>(
    graph: WorkDag,
    action: (plan: OrganizationTaskPlan, org: StarsOrganization) => T
  ): T {
    const stage = graph.organization_stage;
    if (!stage) throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REVOKED");
    return new StarsOrgStore(this.sqlite).withOrganizationTaskPlan(
      stage.team_scope,
      graph.owner_id,
      stage.plan_id,
      stage.organization_version,
      stage.plan_version,
      action
    );
  }

  /** One indexed lookup batch. Return task topics for local matching only, never work contents. */
  organizationRoutingRecords(
    project: string,
    owner: string,
    scope: string,
    version: number,
    excludeGraph: string,
    audience: Set<string>
  ) {
    const tasks = new Map<
      string,
      {
        graph: string;
        node: string;
        attempt: number;
        assignment_id: string;
        topic: string;
        accepted: boolean;
      }
    >();
    if (!audience.size) return [];
    for (const graph of this.dag.list(project, owner)) {
      const stage = graph.organization_stage;
      if (
        !stage ||
        stage.team_scope !== scope ||
        stage.organization_version !== version ||
        graph.archived_at ||
        graph.id === excludeGraph ||
        graph.mode === "cancelled"
      )
        continue;
      for (const node of graph.nodes) {
        const agent = stage.assignments.find((a) => a.node_id === node.id);
        const attempt = node.attempts[0];
        if (
          !agent ||
          !audience.has(agent.assignment_id) ||
          !attempt ||
          attempt.organization_reassignment ||
          node.attempts.length !== 1 ||
          !["running", "completed"].includes(node.status)
        )
          continue;
        tasks.set(attempt.work_id, {
          graph: graph.id,
          node: node.id,
          attempt: attempt.number,
          assignment_id: agent.assignment_id,
          topic: node.title + " " + node.goal,
          accepted: node.status === "completed"
        });
      }
    }
    if (!tasks.size) return [];
    const rows = this.sqlite
      .prepare(
        `
      SELECT w.id, json_extract(w.state_json,'$.dag_binding.graph_id') AS graph,
        json_extract(w.state_json,'$.dag_binding.node_id') AS node,
        json_extract(w.state_json,'$.dag_binding.attempt') AS attempt,
        json_extract(w.state_json,'$.status') AS status
      FROM json_each(?) ids JOIN manager_work w ON w.id=ids.value
      WHERE w.project_id=? AND w.owner_id=?
        AND json_extract(w.state_json,'$.dag_binding.organization_delegated_by.work_id') IS NOT NULL
        AND json_extract(w.state_json,'$.dag_binding.organization_reassignment') IS NULL
        AND json_extract(w.state_json,'$.dag_binding.organization_dispatch')=1
        AND json_extract(w.state_json,'$.dag_binding.bound')=1
        AND (json_extract(w.state_json,'$.status') IN ('queued','running')
          OR (json_extract(w.state_json,'$.status')='completed'
            AND json_extract(w.state_json,'$.stage')='done'
            AND json_extract(w.state_json,'$.review.verdict')='PASS'))`
      )
      .all(JSON.stringify([...tasks.keys()]), project, owner);
    return rows.flatMap((row) => {
      const task = tasks.get(String(row.id));
      if (
        !task ||
        row.graph !== task.graph ||
        row.node !== task.node ||
        row.attempt !== task.attempt ||
        (task.accepted && row.status !== "completed")
      )
        return [];
      // The verified child can finish before the next DAG reconciliation tick.
      return [
        {
          assignment_id: task.assignment_id,
          topic: task.topic,
          accepted: row.status === "completed"
        }
      ];
    });
  }

  organizationParallelCompleted(graph: WorkDag, nodeId: string): boolean {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (node?.attempts.length !== 2) return this.organizationSourceCompleted(graph, nodeId);
    const attempt = node.attempts[1]!;
    const work = this.get(attempt.work_id, graph.owner_id);
    const binding = work?.dag_binding;
    return Boolean(
      graph.organization_parallel?.node_ids.includes(nodeId) &&
      attempt.number === 2 &&
      attempt.organization_reassignment?.previous_work_id === node.attempts[0]?.work_id &&
      work?.status === "completed" &&
      work.stage === "done" &&
      work.review?.verdict === "PASS" &&
      work.project_id === graph.project_id &&
      binding?.organization_dispatch &&
      binding.bound &&
      binding.graph_id === graph.id &&
      binding.node_id === nodeId &&
      binding.attempt === 2 &&
      binding.organization_parallel?.policy_version ===
        graph.organization_parallel.policy_version &&
      JSON.stringify(binding.organization_reassignment) ===
        JSON.stringify(attempt.organization_reassignment)
    );
  }

  organizationSourceCompleted(graph: WorkDag, nodeId: string): boolean {
    const node = graph.nodes.find((n) => n.id === nodeId);
    const attempt = node?.attempts[0];
    const work = attempt && this.get(attempt.work_id, graph.owner_id);
    return Boolean(
      node?.attempts.length === 1 &&
      work?.status === "completed" &&
      work.stage === "done" &&
      work.review?.verdict === "PASS" &&
      work.project_id === graph.project_id &&
      work.dag_binding?.organization_dispatch &&
      work.dag_binding.bound &&
      work.dag_binding.graph_id === graph.id &&
      work.dag_binding.node_id === nodeId &&
      work.dag_binding.attempt === attempt?.number
    );
  }

  organizationQualityEvidence(
    graph: WorkDag,
    reviewerNodeId: string,
    grant: OrganizationQualityGrant
  ): {
    artifact_id: string;
    sha256: string;
    name: string;
    bytes: number;
    version: number;
    content: string;
  }[] {
    const stage = graph.organization_stage;
    const node = graph.nodes.find((n) => n.id === reviewerNodeId);
    const source = graph.nodes.find((n) => n.id === grant.source_node_id);
    const reviewer = stage?.assignments.find((a) => a.node_id === reviewerNodeId);
    const author = stage?.assignments.find((a) => a.node_id === grant.source_node_id);
    const sourceWork = this.get(grant.source_work_id, graph.owner_id);
    if (
      !stage ||
      !node ||
      !source ||
      !reviewer ||
      !author ||
      reviewer.participant_id === author.participant_id ||
      reviewer.assignment_id === author.assignment_id ||
      node.depends_on.length !== 1 ||
      node.depends_on[0] !== source.id ||
      source.attempts.length !== 1 ||
      source.attempts[0]?.work_id !== grant.source_work_id ||
      !this.organizationSourceCompleted(graph, source.id) ||
      sourceWork?.dag_binding?.organization_quality ||
      !grant.criteria.trim() ||
      grant.criteria.length > 2000 ||
      !grant.artifact_refs.length ||
      grant.artifact_refs.length > 8 ||
      new Set(grant.artifact_refs.map((a) => a.id)).size !== grant.artifact_refs.length
    )
      throw new ManagerWorkConflict("ORGANIZATION_QUALITY_INVALID");
    const evidence = grant.artifact_refs.map((ref) => {
      const file = this.runtime.verifiedArtifact(graph.project_id, graph.owner_id, ref.id);
      if (
        !file ||
        file.metadata.work_id !== grant.source_work_id ||
        file.metadata.sha256 !== ref.sha256 ||
        [
          "organization_messages.json",
          "organization_delegation.json",
          "organization_new_tasks.json",
          "organization_initiative.json",
          "organization_initiative_action.json",
          "organization_meeting_turn.json",
          "organization_quality.json"
        ].includes(file.metadata.name.toLowerCase())
      )
        throw new ManagerWorkConflict("ORGANIZATION_QUALITY_EVIDENCE_INVALID");
      return {
        artifact_id: ref.id,
        sha256: ref.sha256,
        name: file.metadata.name,
        bytes: file.metadata.bytes,
        version: file.metadata.version,
        content: file.content
      };
    });
    if (JSON.stringify(evidence).length > 24000)
      throw new ManagerWorkConflict("DEPENDENCY_CONTEXT_LIMIT");
    const revision = sourceWork?.dag_binding?.organization_quality_revision;
    if (revision) {
      const prior = this.get(revision.review_work_id, graph.owner_id)?.dag_binding
        ?.organization_quality;
      const published = this.runtime
        .artifacts(graph.project_id, graph.owner_id, grant.source_work_id)
        .filter((a) => a.published)
        .map((a) => a.id)
        .sort();
      if (
        !prior ||
        prior.criteria !== grant.criteria ||
        JSON.stringify(published) !== JSON.stringify(grant.artifact_refs.map((a) => a.id).sort())
      )
        throw new ManagerWorkConflict("ORGANIZATION_REVISION_REVIEW_INVALID");
      const context = this.organizationRevisionReviewContext(graph, grant);
      if (JSON.stringify([evidence, context]).length > 24000)
        throw new ManagerWorkConflict("DEPENDENCY_CONTEXT_LIMIT");
    }
    return evidence;
  }

  organizationRevisionReviewContext(graph: WorkDag, quality: OrganizationQualityGrant) {
    const work = this.get(quality.source_work_id, graph.owner_id);
    const revision = work?.dag_binding?.organization_quality_revision;
    if (!revision) return undefined;
    const evidence = this.organizationRevisionEvidence(graph, quality.source_node_id, revision);
    return {
      prior_report: evidence.report,
      original_artifacts: evidence.original.map(({ artifact_id, name, sha256 }) => ({
        artifact_id,
        name,
        sha256
      })),
      review_work_id: evidence.review_work_id
    };
  }

  /** Reconstruct a reviewed correction request from immutable published evidence. */
  organizationRevisionEvidence(
    graph: WorkDag,
    revisionNodeId: string,
    revision: OrganizationQualityRevision
  ) {
    const stage = graph.organization_stage;
    const node = graph.nodes.find((n) => n.id === revisionNodeId);
    const review = graph.nodes.find((n) => n.id === revision.review_node_id);
    const reviewWork = this.get(revision.review_work_id, graph.owner_id);
    const grant = reviewWork?.dag_binding?.organization_quality;
    const author = stage?.assignments.find((a) => a.node_id === grant?.source_node_id);
    const reviser = stage?.assignments.find((a) => a.node_id === revisionNodeId);
    if (
      !stage ||
      !node ||
      !review ||
      !reviewWork ||
      !grant ||
      !author ||
      !reviser ||
      node.depends_on.length !== 1 ||
      node.depends_on[0] !== review.id ||
      review.attempts[0]?.work_id !== reviewWork.id ||
      JSON.stringify(review.attempts[0]?.organization_quality) !== JSON.stringify(grant) ||
      !this.organizationSourceCompleted(graph, review.id) ||
      author.assignment_id !== reviser.assignment_id ||
      author.participant_id !== reviser.participant_id ||
      this.get(grant.source_work_id, graph.owner_id)?.dag_binding?.organization_quality_revision ||
      graph.nodes.some(
        (n) =>
          n.id !== revisionNodeId &&
          n.attempts.some((a) => a.organization_quality_revision?.review_work_id === reviewWork.id)
      )
    )
      throw new ManagerWorkConflict("ORGANIZATION_REVISION_INVALID");
    const original = this.organizationQualityEvidence(graph, review.id, grant);
    const file = this.runtime.verifiedArtifact(
      graph.project_id,
      graph.owner_id,
      revision.report_artifact_id
    );
    if (
      !file ||
      file.metadata.work_id !== reviewWork.id ||
      file.metadata.name !== "organization_quality.json" ||
      file.metadata.sha256 !== revision.report_sha256
    )
      throw new ManagerWorkConflict("ORGANIZATION_QUALITY_EVIDENCE_INVALID");
    const report = this.validateOrganizationQuality(reviewWork, {
      files: [{ name: file.metadata.name, content: file.content }]
    });
    if (report?.verdict !== "REVISE")
      throw new ManagerWorkConflict("ORGANIZATION_REVISION_INVALID");
    const result = {
      original,
      report,
      criteria: grant.criteria,
      source_work_id: grant.source_work_id,
      review_work_id: reviewWork.id
    };
    if (JSON.stringify(result).length > 24000)
      throw new ManagerWorkConflict("DEPENDENCY_CONTEXT_LIMIT");
    return result;
  }

  validateOrganizationRevision(work: ManagerWork, files: ManagerWorkFiles): void {
    const revision = work.dag_binding?.organization_quality_revision;
    if (!revision) return;
    const graph = this.dag.get(work.dag_binding!.graph_id, work.owner_id);
    if (!graph) throw new ManagerWorkConflict("ORGANIZATION_REVISION_INVALID");
    const evidence = this.organizationRevisionEvidence(graph, work.dag_binding!.node_id, revision);
    const expected = evidence.original.map((a) => a.name).sort();
    const actual = files.files.map((f) => f.name).sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual))
      throw new ManagerWorkConflict("ORGANIZATION_REVISION_OUTPUT_INVALID");
    if (
      !files.files.some((f) =>
        evidence.original.some((a) => a.name === f.name && a.content !== f.content)
      )
    )
      throw new ManagerWorkConflict("ORGANIZATION_REVISION_OUTPUT_INVALID");
  }

  validateOrganizationQuality(
    work: ManagerWork,
    files: ManagerWorkFiles
  ): OrganizationQualityReport | null {
    if (!work.dag_binding?.organization_dispatch) return null;
    const grant = work.dag_binding.organization_quality;
    const report = files.files.find((f) => f.name.toLowerCase() === "organization_quality.json");
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_QUALITY_REPORT_INVALID");
    };
    if (!grant) {
      if (report) return invalid();
      return null;
    }
    if (!report || report.name !== "organization_quality.json" || files.files.length !== 1)
      return invalid();
    let value: unknown;
    try {
      value = JSON.parse(report.content);
    } catch {
      return invalid();
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const { verdict, summary, findings } = value as Record<string, unknown>;
    if (
      Object.keys(value).length !== 3 ||
      (verdict !== "PASS" && verdict !== "REVISE") ||
      typeof summary !== "string" ||
      !summary.trim() ||
      summary.length > 2000 ||
      !Array.isArray(findings) ||
      findings.length > 12 ||
      (verdict === "REVISE" && !findings.length)
    )
      return invalid();
    const checked: OrganizationQualityReport["findings"] = [];
    for (const raw of findings as unknown[]) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
      const { severity, text, artifact_id } = raw as Record<string, unknown>;
      if (
        Object.keys(raw).length !== 3 ||
        (severity !== "minor" && severity !== "major" && severity !== "critical") ||
        (verdict === "PASS" && severity !== "minor") ||
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 1000 ||
        typeof artifact_id !== "string" ||
        !grant.artifact_refs.some((a) => a.id === artifact_id)
      )
        return invalid();
      checked.push({ severity, text, artifact_id });
    }
    return { verdict, summary, findings: checked };
  }

  organizationParallelEvidence(graph: WorkDag, nodeId: string) {
    const node = graph.nodes.find((n) => n.id === nodeId);
    const grant = graph.organization_parallel;
    if (!node || !grant?.node_ids.includes(nodeId))
      throw new ManagerWorkConflict("ORGANIZATION_PARALLEL_INVALID");
    const evidence = node.depends_on.flatMap((id) => {
      const source = graph.nodes.find((n) => n.id === id);
      const attempt = source?.attempts.at(-1);
      if (
        !grant.node_ids.includes(id) ||
        !attempt ||
        !this.organizationParallelCompleted(graph, id)
      )
        throw new ManagerWorkConflict("DEPENDENCIES_INCOMPLETE");
      const sourceWork = this.get(attempt.work_id, graph.owner_id);
      if (sourceWork?.dag_binding?.organization_parallel?.policy_version !== grant.policy_version)
        throw new ManagerWorkConflict("ORGANIZATION_PARALLEL_INVALID");
      const artifacts = this.runtime
        .artifacts(graph.project_id, graph.owner_id, attempt.work_id)
        .filter(
          (a) =>
            a.published &&
            ![
              "organization_messages.json",
              "organization_delegation.json",
              "organization_new_tasks.json",
              "organization_initiative.json",
              "organization_initiative_action.json",
              "organization_meeting_turn.json",
              "organization_quality.json"
            ].includes(a.name.toLowerCase())
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      if (!artifacts.length) throw new ManagerWorkConflict("DEPENDENCY_ARTIFACT_MISSING");
      return artifacts.map((a) => {
        const file = this.runtime.verifiedArtifact(graph.project_id, graph.owner_id, a.id);
        if (
          !file ||
          file.metadata.work_id !== attempt.work_id ||
          file.metadata.sha256 !== a.sha256 ||
          file.metadata.bytes !== a.bytes
        )
          throw new ManagerWorkConflict("DEPENDENCY_ARTIFACT_MISSING");
        return {
          artifact_id: a.id,
          source_work_id: a.work_id,
          source_node_id: id,
          name: a.name,
          version: a.version,
          sha256: a.sha256,
          bytes: a.bytes,
          content: file.content
        };
      });
    });
    if (evidence.length > 8 || JSON.stringify(evidence).length > 24000)
      throw new ManagerWorkConflict("DEPENDENCY_CONTEXT_LIMIT");
    return evidence;
  }

  organizationMessage(graph: WorkDag, sequence: number): OrganizationMessage | null {
    const stage = graph.organization_stage;
    if (!stage) return null;
    const row = this.sqlite
      .prepare(
        "SELECT sequence,message_json FROM stars_organization_messages WHERE owner_id=? AND team_scope=? AND organization_version=? AND sequence=?"
      )
      .get(graph.owner_id, stage.team_scope, stage.organization_version, sequence) as
      { sequence: number; message_json: string } | undefined;
    return row
      ? {
          ...(JSON.parse(row.message_json) as Omit<OrganizationMessage, "sequence">),
          sequence: row.sequence
        }
      : null;
  }

  organizationReply(graph: WorkDag, request: OrganizationMessage): OrganizationMessage | null {
    const stage = graph.organization_stage;
    const requestAuthor = request.author;
    if (!stage || requestAuthor.kind !== "agent" || request.conversation?.kind !== "request")
      return null;
    const row = this.sqlite
      .prepare(
        `SELECT sequence,message_json FROM stars_organization_messages WHERE owner_id=? AND team_scope=? AND organization_version=?
       AND json_extract(message_json,'$.conversation.kind')='reply'
       AND json_extract(message_json,'$.conversation.request_sequence')=? ORDER BY sequence LIMIT 1`
      )
      .get(graph.owner_id, stage.team_scope, stage.organization_version, request.sequence) as
      { sequence: number; message_json: string } | undefined;
    if (!row) return null;
    const reply = {
      ...(JSON.parse(row.message_json) as Omit<OrganizationMessage, "sequence">),
      sequence: row.sequence
    };
    const author = reply.author;
    if (
      author.kind !== "agent" ||
      author.graph_id !== graph.id ||
      !request.recipients.some(
        (r) =>
          r.assignment_id === author.assignment_id && r.participant_id === author.participant_id
      ) ||
      !reply.recipients.some(
        (r) =>
          r.assignment_id === requestAuthor.assignment_id &&
          r.participant_id === requestAuthor.participant_id
      )
    )
      throw new ManagerWorkConflict("ORGANIZATION_REPLY_INVALID");
    if (!this.organizationSourceCompleted(graph, author.node_id)) return null;
    const node = graph.nodes.find((n) => n.id === author.node_id);
    const assigned = stage.assignments.find((a) => a.node_id === author.node_id);
    if (
      node?.attempts[0]?.work_id !== author.work_id ||
      assigned?.assignment_id !== author.assignment_id ||
      assigned.participant_id !== author.participant_id
    )
      throw new ManagerWorkConflict("ORGANIZATION_REPLY_INVALID");
    return reply;
  }

  /** Bounded candidate set. Caller still checks live links, visibility and the published file. */
  organizationCaseSources(owner: string, project: string, scope: string, version: number) {
    const store = new StarsOrgStore(this.sqlite);
    const org = store.organization(scope, owner);
    if (!org || org.version !== version || this.dag.projectMode(project, owner) !== "active")
      return null;
    const rows = this.sqlite
      .prepare(
        `
 SELECT w.id, json_extract(a.value,'$.participant_id') AS agent,json_extract(a.value,'$.assignment_id') AS assignment,
 json_extract(w.state_json,'$.dag_binding.organization_communication.experience') AS visibility
 FROM manager_work w JOIN work_dags d ON d.id=json_extract(w.state_json,'$.dag_binding.graph_id')
 AND d.owner_id=w.owner_id AND d.project_id=w.project_id
 JOIN json_each(d.state_json,'$.organization_stage.assignments') a
 ON json_extract(a.value,'$.node_id')=json_extract(w.state_json,'$.dag_binding.node_id')
 JOIN work_artifact_versions f ON f.work_id=w.id AND f.name='stars-case.json' AND f.project_id=w.project_id AND f.published=1
 WHERE w.owner_id=? AND w.project_id=? AND json_extract(d.state_json,'$.organization_stage.team_scope')=?
 AND json_extract(d.state_json,'$.organization_stage.organization_version')=?
 AND json_extract(d.state_json,'$.archived_at') IS NULL
 AND json_extract(w.state_json,'$.status')='completed' AND json_extract(w.state_json,'$.review.verdict')='PASS'
 AND json_extract(w.state_json,'$.dag_binding.organization_dispatch')=1
 AND json_extract(w.state_json,'$.dag_binding.bound')=1 AND json_extract(w.state_json,'$.dag_binding.organization_reassignment') IS NULL
 AND json_extract(w.state_json,'$.dag_binding.organization_communication.experience') IN ('network','personal')
 ORDER BY w.rowid DESC LIMIT 40`
      )
      .all(owner, project, scope, version) as unknown as Array<{
      id: string;
      agent: string;
      assignment: string;
      visibility: "network" | "personal";
    }>;
    return { org, canvas: store.organizationCanvas(scope, owner).canvas, rows };
  }

  /** Only explicitly selected messages addressed to this exact active assignment
   * and roster revision may enter the immutable task-only context. */
  organizationInbox(
    owner: string,
    org: StarsOrganization,
    assignmentId: string,
    participantId: string,
    sequences: number[]
  ): OrganizationMessage[] {
    if (
      sequences.length > 8 ||
      new Set(sequences).size !== sequences.length ||
      sequences.some((sequence) => !Number.isSafeInteger(sequence) || sequence < 1)
    )
      throw new ManagerWorkConflict("ORGANIZATION_INBOX_INVALID");
    return sequences.map((sequence) => {
      const row = this.sqlite
        .prepare(
          "SELECT message_json FROM stars_organization_messages WHERE owner_id=? AND team_scope=? AND organization_version=? AND sequence=?"
        )
        .get(owner, org.team_scope, org.version, sequence) as { message_json: string } | undefined;
      if (!row) throw new ManagerWorkConflict("ORGANIZATION_INBOX_UNAVAILABLE");
      const message = JSON.parse(row.message_json) as Omit<OrganizationMessage, "sequence">;
      if (
        !message.recipients.some(
          (r) => r.assignment_id === assignmentId && r.participant_id === participantId
        )
      )
        throw new ManagerWorkConflict("ORGANIZATION_INBOX_UNAVAILABLE");
      return { ...message, sequence };
    });
  }

  /** Reconstruct only addressed, published, byte-verified evidence. */
  organizationInboxArtifacts(owner: string, project: string, inbox: OrganizationMessage[]) {
    const evidence = [];
    let total = 0;
    for (const message of inbox) {
      if (!message.artifacts?.length) continue;
      if (message.author.kind !== "agent")
        throw new ManagerWorkConflict("ORGANIZATION_ARTIFACT_UNAVAILABLE");
      const author = message.author;
      const source = this.get(author.work_id, owner);
      const graph = this.dag.get(author.graph_id, owner);
      const stage = graph?.organization_stage;
      const assignment = stage?.assignments.find((a) => a.node_id === author.node_id);
      const node = graph?.nodes.find((n) => n.id === author.node_id);
      if (
        !source ||
        source.status !== "completed" ||
        source.stage !== "done" ||
        source.review?.verdict !== "PASS" ||
        source.project_id !== project ||
        !source.dag_binding?.organization_dispatch ||
        !source.dag_binding.bound ||
        source.dag_binding.graph_id !== author.graph_id ||
        source.dag_binding.node_id !== author.node_id ||
        !node?.attempts.some(
          (attempt) =>
            attempt.work_id === source.id && attempt.number === source.dag_binding?.attempt
        ) ||
        stage?.team_scope !== message.team_scope ||
        stage.organization_version !== message.organization_version ||
        assignment?.assignment_id !== author.assignment_id ||
        assignment.participant_id !== author.participant_id
      )
        throw new ManagerWorkConflict("ORGANIZATION_ARTIFACT_UNAVAILABLE");
      for (const ref of message.artifacts) {
        if (ref.project_id !== project || ref.work_id !== source.id)
          throw new ManagerWorkConflict("ORGANIZATION_ARTIFACT_UNAVAILABLE");
        const file = this.runtime.verifiedArtifact(project, owner, ref.artifact_id);
        if (
          !file ||
          file.metadata.work_id !== ref.work_id ||
          file.metadata.name !== ref.name ||
          file.metadata.version !== ref.version ||
          file.metadata.bytes !== ref.bytes ||
          file.metadata.sha256 !== ref.sha256 ||
          ref.name.toLowerCase() === "organization_messages.json"
        )
          throw new ManagerWorkConflict("ORGANIZATION_ARTIFACT_UNAVAILABLE");
        total += ref.bytes;
        if (total > 24000 || evidence.length >= 8)
          throw new ManagerWorkConflict("ORGANIZATION_ARTIFACT_CONTEXT_LIMIT");
        evidence.push({ message_sequence: message.sequence, ...ref, content: file.content });
      }
    }
    return evidence;
  }

  validateOrganizationMeetingTurn(
    work: ManagerWork,
    files: ManagerWorkFiles
  ): OrganizationMeetingTurnReport | null {
    if (!work.dag_binding?.organization_dispatch) return null;
    const origin = work.dag_binding.organization_meeting_turn;
    const file = files.files.find((f) => f.name.toLowerCase() === "organization_meeting_turn.json");
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_MEETING_TURN_INVALID");
    };
    if (!origin) {
      if (file) return invalid();
      return null;
    }
    if (!file || file.name !== "organization_meeting_turn.json" || files.files.length !== 1)
      return invalid();
    let value: unknown;
    try {
      value = JSON.parse(file.content);
    } catch {
      return invalid();
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const record = value as Record<string, unknown>;
    const validText = (t: unknown): t is string =>
      typeof t === "string" && Boolean(t.trim()) && t.length <= 2000;
    if (origin.resolution) {
      if (
        record.action !== "resolve" ||
        Object.keys(record).length !== 4 ||
        !validText(record.text) ||
        !Array.isArray(record.basis) ||
        !record.basis.length ||
        record.basis.length > 32 ||
        new Set(record.basis).size !== record.basis.length ||
        record.basis.some(
          (id: unknown) => typeof id !== "string" || !origin.resolution!.basis_ids.includes(id)
        ) ||
        !Array.isArray(record.tasks) ||
        record.tasks.length > 4
      )
        return invalid();
      const snapshot = JSON.parse(origin.context) as {
        protocol: OrganizationMeetingProtocol;
      };
      if (!completeMeetingBasis(snapshot.protocol, record.basis as string[])) return invalid();
      const tasks: { title: string; goal: string; assignment_id: string }[] = [];
      for (const task of record.tasks as unknown[]) {
        if (
          !task ||
          typeof task !== "object" ||
          Array.isArray(task) ||
          Object.keys(task).length !== 3
        )
          return invalid();
        const t = task as Record<string, unknown>;
        if (
          !validText(t.title) ||
          t.title.length > 160 ||
          !validText(t.goal) ||
          typeof t.assignment_id !== "string" ||
          !origin.resolution.candidate_assignment_ids.includes(t.assignment_id)
        )
          return invalid();
        tasks.push({ title: t.title, goal: t.goal, assignment_id: t.assignment_id });
      }
      return { action: "resolve", text: record.text, basis: record.basis as string[], tasks };
    }
    if (
      record.action === "claim" &&
      Object.keys(record).length === 3 &&
      (record.kind === "hypothesis" ||
        record.kind === "argument_for" ||
        record.kind === "argument_against") &&
      validText(record.text)
    )
      return { action: "claim", kind: record.kind, text: record.text };
    if (
      record.action === "object" &&
      Object.keys(record).length === 4 &&
      typeof record.target_claim_id === "string" &&
      origin.claim_ids.includes(record.target_claim_id) &&
      validText(record.weak_point) &&
      validText(record.proposal)
    )
      return {
        action: "object",
        target_claim_id: record.target_claim_id,
        weak_point: record.weak_point,
        proposal: record.proposal
      };
    return invalid();
  }

  /** Resolve only owner-selected organization nodes in the exact project and
   * roster. No project memory, arbitrary file paths, or control artifacts. */
  organizationInitiativeEvidence(
    project: string,
    owner: string,
    scope: string,
    orgVersion: number,
    sources: StarsInitiativeSource[]
  ): StarsInitiativeEvidence[] {
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_INITIATIVE_SOURCE_INVALID");
    };
    if (
      !sources.length ||
      sources.length > 4 ||
      new Set(sources.map((s) => JSON.stringify([s.graph_id, s.node_id]))).size !==
        sources.length ||
      this.dag.projectMode(project, owner) !== "active"
    )
      return invalid();
    const evidence = sources.map((source, i): StarsInitiativeEvidence => {
      const graph = this.dag.get(source.graph_id, owner);
      const stage = graph?.organization_stage;
      const node = graph?.nodes.find((n) => n.id === source.node_id);
      const assignment = stage?.assignments.find((a) => a.node_id === source.node_id);
      if (
        !graph ||
        !stage ||
        !node ||
        !assignment ||
        graph.project_id !== project ||
        graph.owner_id !== owner ||
        graph.archived_at ||
        graph.mode !== "active" ||
        stage.team_scope !== scope ||
        stage.organization_version !== orgVersion ||
        source.artifact_names.length > 2 ||
        new Set(source.artifact_names).size !== source.artifact_names.length ||
        source.artifact_names.some(
          (name) =>
            !name.trim() ||
            name.length > 160 ||
            name.toLowerCase().startsWith("organization_") ||
            name.includes("/") ||
            name.includes("\\")
        )
      )
        return invalid();
      const planRow = this.sqlite
        .prepare(
          "SELECT state_json FROM stars_organization_task_plans WHERE owner_id=? AND team_scope=? AND id=? AND version=? AND organization_version=?"
        )
        .get(owner, scope, stage.plan_id, stage.plan_version, orgVersion) as
        { state_json: string } | undefined;
      if (!planRow) return invalid();
      const plan = JSON.parse(planRow.state_json) as OrganizationTaskPlan;
      if (plan.initiative_origin || plan.meeting_turn_origin || plan.reports.length)
        return invalid();
      const attempt = node.attempts.at(-1);
      const work = attempt ? this.get(attempt.work_id, owner) : null;
      if (
        attempt &&
        (!work ||
          work.project_id !== project ||
          !work.dag_binding?.organization_dispatch ||
          !work.dag_binding.bound ||
          work.dag_binding.graph_id !== graph.id ||
          work.dag_binding.node_id !== node.id ||
          work.dag_binding.attempt !== attempt.number)
      )
        return invalid();
      const reviewed = this.organizationSourceCompleted(graph, node.id);
      if (work?.status === "completed" && !reviewed && source.artifact_names.length)
        return invalid();
      const artifacts =
        reviewed && work
          ? source.artifact_names.map((name) => {
              const matches = this.runtime
                .artifacts(project, owner, work.id)
                .filter((a) => a.published && a.name === name);
              if (matches.length !== 1) return invalid();
              const file = this.runtime.verifiedArtifact(project, owner, matches[0]!.id);
              if (
                !file ||
                file.metadata.work_id !== work.id ||
                file.metadata.name !== name ||
                file.metadata.sha256 !== matches[0]!.sha256 ||
                Buffer.byteLength(file.content, "utf8") > 8000
              )
                return invalid();
              return {
                id: file.metadata.id,
                name,
                sha256: file.metadata.sha256,
                content: file.content
              };
            })
          : [];
      return {
        source_id: "source-" + (i + 1),
        graph_id: graph.id,
        graph_version: graph.version,
        node_id: node.id,
        assignment_id: assignment.assignment_id,
        title: node.title,
        node_status: node.status,
        work_id: work?.id ?? null,
        work_status: work?.status ?? null,
        reviewed,
        artifacts
      };
    });
    if (Buffer.byteLength(JSON.stringify(evidence), "utf8") > 16000) return invalid();
    return evidence;
  }

  /** Only the current settled automatic or pending manual occurrence may
   * enter manager review. Completed evaluation is not execution authority. */
  organizationInitiativeActionSource(
    project: string,
    owner: string,
    scope: string,
    orgVersion: number,
    rule: StarsProactiveRule,
    workId: string,
    sha256: string
  ): {
    origin: OrganizationInitiativeOrigin;
    report: OrganizationInitiativeReport;
    plan_id: string;
    graph_id: string;
    assignment_id: string;
  } {
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_INITIATIVE_ACTION_INVALID");
    };
    if (
      rule.team_scope !== scope ||
      rule.organization_version !== orgVersion ||
      !rule.occurrence ||
      rule.action_history?.some((entry) => entry.due_at === rule.occurrence?.due_at) ||
      (rule.action_history?.length ?? 0) >= 32 ||
      this.dag.projectMode(project, owner) !== "active"
    )
      return invalid();
    const source = this.get(workId, owner);
    const binding = source?.dag_binding;
    const origin = binding?.organization_initiative;
    const graph = binding && this.dag.get(binding.graph_id, owner);
    const stage = graph?.organization_stage;
    if (
      !source ||
      !binding ||
      !origin ||
      origin.manager_review ||
      !graph ||
      !stage ||
      source.project_id !== project ||
      origin.project_id !== project ||
      graph.project_id !== project ||
      graph.archived_at ||
      graph.mode !== "active" ||
      stage.team_scope !== scope ||
      stage.organization_version !== orgVersion ||
      origin.rule_id !== rule.id ||
      origin.due_at !== rule.occurrence.due_at ||
      binding.node_id !== "evaluate" ||
      !this.organizationSourceCompleted(graph, "evaluate") ||
      graph.nodes.find((n) => n.id === "evaluate")?.attempts[0]?.work_id !== workId ||
      !stage.assignments.some(
        (a) => a.node_id === "evaluate" && a.assignment_id === rule.input.assignment_id
      )
    )
      return invalid();
    const planRow = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_organization_task_plans WHERE owner_id=? AND team_scope=? AND id=? AND version=? AND organization_version=?"
      )
      .get(owner, scope, stage.plan_id, stage.plan_version, orgVersion) as
      { state_json: string } | undefined;
    if (!planRow) return invalid();
    const plan = JSON.parse(planRow.state_json) as OrganizationTaskPlan;
    if (plan.reports.length || JSON.stringify(plan.initiative_origin) !== JSON.stringify(origin))
      return invalid();
    const automatic = rule.input.automatic_evaluation;
    if (automatic) {
      if (
        !["scheduled", "completed"].includes(rule.status) ||
        !rule.automatic_run ||
        rule.automatic_run.work_id !== workId ||
        rule.automatic_run.graph_id !== graph.id ||
        rule.automatic_run.plan_id !== stage.plan_id ||
        origin.rule_version + 1 !== rule.version ||
        origin.automatic_policy_version !== automatic.expected_policy_version ||
        automatic.project_id !== project ||
        automatic.context !== origin.context
      )
        return invalid();
      if (automatic.dynamic_sources) {
        if (
          JSON.stringify(
            this.organizationInitiativeEvidence(
              project,
              owner,
              scope,
              orgVersion,
              automatic.dynamic_sources
            )
          ) !== JSON.stringify(origin.dynamic_evidence)
        )
          return invalid();
      } else if (origin.dynamic_evidence !== undefined) return invalid();
    } else if (
      rule.status !== "pending_review" ||
      origin.rule_version !== rule.version ||
      origin.automatic_policy_version !== undefined ||
      origin.dynamic_evidence !== undefined ||
      !this.organizationWorkAllowed(source)
    )
      return invalid();
    const artifacts = this.runtime.artifacts(project, owner, source.id).filter((a) => a.published);
    if (artifacts.length !== 1 || artifacts[0]!.name !== "organization_initiative.json")
      return invalid();
    const file = this.runtime.verifiedArtifact(project, owner, artifacts[0]!.id);
    if (!file || file.metadata.work_id !== source.id || file.metadata.sha256 !== sha256)
      return invalid();
    const report = this.validateOrganizationInitiative(source, {
      files: [{ name: file.metadata.name, content: file.content }]
    });
    if (!report || report.decision !== "PROPOSE") return invalid();
    return {
      origin,
      report,
      plan_id: stage.plan_id,
      graph_id: graph.id,
      assignment_id: rule.input.assignment_id
    };
  }

  validateOrganizationInitiativeAction(
    work: ManagerWork,
    files: ManagerWorkFiles
  ): OrganizationInitiativeActionReport | null {
    if (!work.dag_binding?.organization_dispatch) return null;
    const grant = work.dag_binding.organization_initiative?.manager_review;
    const file = files.files.find(
      (f) => f.name.toLowerCase() === "organization_initiative_action.json"
    );
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_INITIATIVE_ACTION_INVALID");
    };
    if (!grant) {
      if (file) return invalid();
      return null;
    }
    if (!file || file.name !== "organization_initiative_action.json" || files.files.length !== 1)
      return invalid();
    let value: unknown;
    try {
      value = JSON.parse(file.content);
    } catch {
      return invalid();
    }
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== 3
    )
      return invalid();
    const { decision, rationale, selections } = value as Record<string, unknown>;
    if (
      (decision !== "ACCEPT" && decision !== "REJECT") ||
      typeof rationale !== "string" ||
      !rationale.trim() ||
      rationale.length > 2000 ||
      !Array.isArray(selections) ||
      selections.length > grant.report.proposed_tasks.length ||
      selections.length > (grant.max_tasks ?? 4) ||
      (decision === "ACCEPT" ? selections.length === 0 : selections.length !== 0)
    )
      return invalid();
    const checked: OrganizationInitiativeActionReport["selections"] = [];
    for (const raw of selections as unknown[]) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== 2)
        return invalid();
      const { proposal_index, assignment_id } = raw as Record<string, unknown>;
      if (
        typeof proposal_index !== "number" ||
        !Number.isInteger(proposal_index) ||
        proposal_index < 0 ||
        proposal_index >= grant.report.proposed_tasks.length ||
        checked.some((s) => s.proposal_index === proposal_index) ||
        typeof assignment_id !== "string" ||
        !grant.candidate_assignment_ids.includes(assignment_id)
      )
        return invalid();
      checked.push({ proposal_index, assignment_id });
    }
    return { decision, rationale, selections: checked };
  }

  validateOrganizationInitiative(
    work: ManagerWork,
    files: ManagerWorkFiles
  ): OrganizationInitiativeReport | null {
    if (!work.dag_binding?.organization_dispatch) return null;
    const grant = work.dag_binding.organization_initiative;
    const file = files.files.find((f) => f.name.toLowerCase() === "organization_initiative.json");
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_INITIATIVE_REPORT_INVALID");
    };
    if (!grant || grant.manager_review) {
      if (file) return invalid();
      return null;
    }
    if (!file || file.name !== "organization_initiative.json" || files.files.length !== 1)
      return invalid();
    let value: unknown;
    try {
      value = JSON.parse(file.content);
    } catch {
      return invalid();
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const { decision, summary, proposed_tasks, evidence_refs } = value as Record<string, unknown>;
    const dynamic = grant.dynamic_evidence;
    if (
      dynamic &&
      (!Array.isArray(evidence_refs) ||
        evidence_refs.length > dynamic.length ||
        new Set(evidence_refs).size !== evidence_refs.length ||
        evidence_refs.some(
          (id: unknown) => typeof id !== "string" || !dynamic.some((s) => s.source_id === id)
        ) ||
        (decision === "PROPOSE" && !evidence_refs.length))
    )
      return invalid();
    if (
      Object.keys(value).length !== (dynamic ? 4 : 3) ||
      (!dynamic && evidence_refs !== undefined) ||
      (decision !== "NO_ACTION" && decision !== "PROPOSE" && decision !== "INSUFFICIENT_CONTEXT") ||
      typeof summary !== "string" ||
      !summary.trim() ||
      summary.length > 2000 ||
      !Array.isArray(proposed_tasks) ||
      proposed_tasks.length > 4 ||
      (decision === "PROPOSE" ? proposed_tasks.length === 0 : proposed_tasks.length !== 0) ||
      proposed_tasks.some((t: unknown) => typeof t !== "string" || !t.trim() || t.length > 1000)
    )
      return invalid();
    return {
      decision,
      summary,
      proposed_tasks: proposed_tasks as string[],
      ...(dynamic ? { evidence_refs: evidence_refs as string[] } : {})
    };
  }

  validateOrganizationTaskCreation(
    work: ManagerWork,
    files: ManagerWorkFiles
  ): Pick<OrganizationTaskPlanInput, "title" | "nodes"> | null {
    if (!work.dag_binding?.organization_dispatch) return null;
    const grant = work.dag_binding.organization_task_creation;
    const file = files.files.find((f) => f.name.toLowerCase() === "organization_new_tasks.json");
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_TASK_CREATION_INVALID");
    };
    if (!grant) {
      if (file) return invalid();
      return null;
    }
    if (!file || file.name !== "organization_new_tasks.json" || files.files.length !== 1)
      return invalid();
    let value: unknown;
    try {
      value = JSON.parse(file.content);
    } catch {
      return invalid();
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const { title, nodes } = value as Record<string, unknown>;
    if (
      Object.keys(value).length !== 2 ||
      typeof title !== "string" ||
      !title.trim() ||
      title.length > 160 ||
      !Array.isArray(nodes) ||
      !nodes.length ||
      nodes.length > 4
    )
      return invalid();
    const checked: OrganizationTaskPlanInput["nodes"] = [];
    const normalized = (text: string) =>
      text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
    const seenTasks = new Set<string>();
    for (const raw of nodes as unknown[]) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
      const { id, title, goal, assignment_id, depends_on } = raw as Record<string, unknown>;
      if (
        Object.keys(raw).length !== 5 ||
        typeof id !== "string" ||
        !/^[A-Za-z0-9_-]{1,60}$/.test(id) ||
        checked.some((n) => n.id === id) ||
        typeof title !== "string" ||
        !title.trim() ||
        title.length > 160 ||
        typeof goal !== "string" ||
        !goal.trim() ||
        goal.length > 4000 ||
        typeof assignment_id !== "string" ||
        !grant.assignment_ids.includes(assignment_id) ||
        !Array.isArray(depends_on) ||
        depends_on.length > 3 ||
        new Set(depends_on).size !== depends_on.length ||
        depends_on.some((d: unknown) => typeof d !== "string" || !checked.some((n) => n.id === d))
      )
        return invalid();
      // Different ids must not bypass the existing four-task fan-out ceiling
      // by submitting the same goal to the same executor repeatedly.
      const taskKey = JSON.stringify([assignment_id, normalized(goal)]);
      if (seenTasks.has(taskKey)) return invalid();
      seenTasks.add(taskKey);
      checked.push({ id, title, goal, assignment_id, depends_on: depends_on as string[] });
    }
    return { title, nodes: checked };
  }

  validateOrganizationDelegation(work: ManagerWork, files: ManagerWorkFiles): string[] {
    if (!work.dag_binding?.organization_dispatch) return [];
    const file = files.files.find((f) => f.name.toLowerCase() === "organization_delegation.json");
    if (!file) return [];
    const allowed = work.dag_binding.organization_management?.target_node_ids ?? [];
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_DELEGATION_INVALID");
    };
    if (!allowed.length || file.name !== "organization_delegation.json") return invalid();
    let value: unknown;
    try {
      value = JSON.parse(file.content);
    } catch {
      return invalid();
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const { node_ids, rationale } = value as Record<string, unknown>;
    if (
      Object.keys(value).length !== 2 ||
      !Array.isArray(node_ids) ||
      !node_ids.length ||
      node_ids.length > 4 ||
      new Set(node_ids).size !== node_ids.length ||
      node_ids.some((id: unknown) => typeof id !== "string" || !allowed.includes(id)) ||
      typeof rationale !== "string" ||
      !rationale.trim() ||
      rationale.length > 2000
    )
      return invalid();
    return node_ids as string[];
  }

  validateOrganizationOutbox(work: ManagerWork, files: ManagerWorkFiles) {
    if (!work.dag_binding?.organization_dispatch) return [];
    const file = files.files.find((f) => f.name.toLowerCase() === "organization_messages.json");
    if (!file) return [];
    const allowed = work.dag_binding.organization_communication?.recipient_assignment_ids ?? [];
    const invalid = (): never => {
      throw new ManagerWorkConflict("ORGANIZATION_OUTBOX_INVALID");
    };
    if (!allowed.length || file.name !== "organization_messages.json") return invalid();
    let value: unknown;
    try {
      value = JSON.parse(file.content);
    } catch {
      return invalid();
    }
    if (!Array.isArray(value) || value.length > 4) return invalid();
    const seen = new Set<string>();
    const messages: {
      assignment_id: string;
      text: string;
      artifact_names: string[];
      conversation?: OrganizationMessage["conversation"];
    }[] = [];
    for (const item of value as unknown[]) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return invalid();
      const { assignment_id, text, artifact_names, kind, request_sequence } = item as Record<
        string,
        unknown
      >;
      if (
        Object.keys(item).some(
          (key) =>
            !["assignment_id", "text", "artifact_names", "kind", "request_sequence"].includes(key)
        ) ||
        typeof assignment_id !== "string" ||
        !allowed.includes(assignment_id) ||
        seen.has(assignment_id) ||
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 4000
      )
        return invalid();
      const names = artifact_names === undefined ? [] : artifact_names;
      if (
        !Array.isArray(names) ||
        names.length > 4 ||
        new Set(names).size !== names.length ||
        names.some(
          (name: unknown) =>
            typeof name !== "string" ||
            name.toLowerCase() === "organization_messages.json" ||
            !files.files.some((f) => f.name === name)
        )
      )
        return invalid();
      const namesChecked = names as string[];
      if (
        namesChecked.reduce(
          (sum, name) =>
            sum + Buffer.byteLength(files.files.find((f) => f.name === name)!.content, "utf8"),
          0
        ) > 24000
      )
        return invalid();
      let conversation: OrganizationMessage["conversation"];
      if (kind === "request" && request_sequence === undefined) {
        conversation = { kind: "request" };
      } else if (
        kind === "reply" &&
        typeof request_sequence === "number" &&
        Number.isSafeInteger(request_sequence) &&
        request_sequence > 0
      ) {
        if (
          !work.dag_binding.organization_communication?.inbox_sequences.includes(request_sequence)
        )
          return invalid();
        const graph = this.dag.get(work.dag_binding.graph_id, work.owner_id);
        const stage = graph?.organization_stage;
        const sender = stage?.assignments.find((a) => a.node_id === work.dag_binding?.node_id);
        if (!stage || !sender) return invalid();
        const row = this.sqlite
          .prepare(
            "SELECT message_json FROM stars_organization_messages WHERE owner_id=? AND team_scope=? AND organization_version=? AND sequence=?"
          )
          .get(work.owner_id, stage.team_scope, stage.organization_version, request_sequence) as
          { message_json: string } | undefined;
        if (!row) return invalid();
        const original = JSON.parse(row.message_json) as OrganizationMessage;
        if (
          original.conversation?.kind !== "request" ||
          original.author.kind !== "agent" ||
          original.author.assignment_id !== assignment_id ||
          !original.recipients.some(
            (r) =>
              r.assignment_id === sender.assignment_id && r.participant_id === sender.participant_id
          )
        )
          return invalid();
        conversation = { kind: "reply", request_sequence };
      } else if (kind !== undefined || request_sequence !== undefined) {
        return invalid();
      }
      seen.add(assignment_id);
      messages.push({
        assignment_id,
        text,
        artifact_names: namesChecked,
        ...(conversation ? { conversation } : {})
      });
    }
    return messages;
  }

  /** Called only inside the artifact publication transaction. No model-provided
   * author, scope, revision, or arbitrary recipient is accepted. */
  private publishOrganizationOutbox(work: ManagerWork, files: ManagerWorkFiles): void {
    const messages = this.validateOrganizationOutbox(work, files);
    if (!messages.length) return;
    if (work.review?.verdict !== "PASS")
      throw new ManagerWorkConflict("ORGANIZATION_OUTBOX_REVIEW_REQUIRED");
    const graph = this.dag.get(work.dag_binding!.graph_id, work.owner_id);
    const stage = graph?.organization_stage;
    const source = stage?.assignments.find((a) => a.node_id === work.dag_binding!.node_id);
    if (!graph || !stage || !source) throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REVOKED");
    const row = this.sqlite
      .prepare(
        "SELECT state_json FROM stars_org_snapshots WHERE owner_id=? AND team_scope=? AND version=?"
      )
      .get(work.owner_id, stage.team_scope, stage.organization_version) as
      { state_json: string } | undefined;
    if (!row) throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REVOKED");
    const org = JSON.parse(row.state_json) as StarsOrganization;
    for (const entry of messages) {
      const assignment = org.configuration.assignments.find((a) => a.id === entry.assignment_id);
      const participant = org.configuration.participants.find(
        (p) => p.id === assignment?.participant_id
      );
      if (!assignment || participant?.kind !== "agent" || assignment.id === source.assignment_id)
        throw new ManagerWorkConflict("ORGANIZATION_OUTBOX_INVALID");
      const requestId =
        "agent-msg-" +
        createHash("sha256")
          .update(JSON.stringify([work.id, assignment.id]))
          .digest("hex");
      const artifacts: OrganizationMessageArtifact[] = entry.artifact_names.map((name) => {
        const meta = this.runtime
          .artifacts(work.project_id, work.owner_id, work.id)
          .find((a) => a.name === name);
        const output = files.files.find((f) => f.name === name);
        if (
          !meta ||
          !output ||
          meta.bytes !== Buffer.byteLength(output.content, "utf8") ||
          meta.sha256 !== createHash("sha256").update(output.content, "utf8").digest("hex")
        )
          throw new ManagerWorkConflict("ORGANIZATION_ARTIFACT_UNAVAILABLE");
        return {
          artifact_id: meta.id,
          project_id: meta.project_id,
          work_id: meta.work_id,
          name: meta.name,
          version: meta.version,
          bytes: meta.bytes,
          sha256: meta.sha256
        };
      });
      const fingerprint = JSON.stringify([
        work.id,
        assignment.id,
        entry.text,
        ...(artifacts.length || entry.conversation ? [artifacts, entry.conversation ?? null] : [])
      ]);
      const prior = this.sqlite
        .prepare(
          "SELECT request_json FROM stars_organization_messages WHERE owner_id=? AND team_scope=? AND client_request_id=?"
        )
        .get(work.owner_id, stage.team_scope, requestId) as { request_json: string } | undefined;
      if (prior) {
        if (prior.request_json !== fingerprint)
          throw new ManagerWorkConflict("ORGANIZATION_OUTBOX_CONFLICT");
        continue;
      }
      if (entry.conversation?.kind === "reply") {
        const answered = this.sqlite
          .prepare(
            `SELECT 1 FROM stars_organization_messages WHERE owner_id=? AND team_scope=? AND organization_version=?
           AND json_extract(message_json,'$.conversation.kind')='reply'
           AND json_extract(message_json,'$.conversation.request_sequence')=?`
          )
          .get(
            work.owner_id,
            stage.team_scope,
            stage.organization_version,
            entry.conversation.request_sequence
          );
        if (answered) throw new ManagerWorkConflict("ORGANIZATION_REQUEST_ALREADY_ANSWERED");
      }
      const message: Omit<OrganizationMessage, "sequence"> = {
        team_scope: stage.team_scope,
        organization_version: stage.organization_version,
        client_request_id: requestId,
        author: {
          kind: "agent",
          assignment_id: source.assignment_id,
          participant_id: source.participant_id,
          work_id: work.id,
          graph_id: graph.id,
          node_id: source.node_id
        },
        target: { kind: "direct", assignment_id: assignment.id },
        recipients: [
          {
            assignment_id: assignment.id,
            participant_id: participant.id,
            department_id: assignment.department_id,
            title: assignment.title,
            name: participant.name
          }
        ],
        text: entry.text,
        ...(artifacts.length ? { artifacts } : {}),
        ...(entry.conversation ? { conversation: entry.conversation } : {}),
        created_at: new Date().toISOString(),
        delivery_status: "recorded",
        execution_enabled: false
      };
      this.sqlite
        .prepare(
          "INSERT INTO stars_organization_messages(owner_id,team_scope,client_request_id,organization_version,request_json,message_json,created_at) VALUES(?,?,?,?,?,?,?)"
        )
        .run(
          work.owner_id,
          stage.team_scope,
          requestId,
          stage.organization_version,
          fingerprint,
          JSON.stringify(message),
          message.created_at
        );
    }
  }

  publish(id: string, ownerId: string, files: ManagerWorkFiles): string[] {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.assertWritable(ownerId);
      const state = this.get(id, ownerId);
      if (
        !state ||
        state.stage !== "publish" ||
        state.status !== "running" ||
        JSON.stringify(state.draft) !== JSON.stringify(files)
      )
        throw new ManagerWorkConflict("EXECUTION_NOT_PUBLISHABLE");
      if (!this.workStarsInputsAllowed(state))
        throw new ManagerWorkConflict("STARS_MESSAGE_ACCESS_REVOKED");
      if (!this.organizationWorkAllowed(state))
        throw new ManagerWorkConflict("ORGANIZATION_DISPATCH_REVOKED");
      this.validateOrganizationRevision(state, files);
      if (state.dag_binding?.organization_quality_revision && state.review?.verdict !== "PASS")
        throw new ManagerWorkConflict("ORGANIZATION_QUALITY_REVIEW_REQUIRED");
      const quality = this.validateOrganizationQuality(state, files);
      if (quality && state.review?.verdict !== "PASS")
        throw new ManagerWorkConflict("ORGANIZATION_QUALITY_REVIEW_REQUIRED");
      const meetingTurn = this.validateOrganizationMeetingTurn(state, files);
      if (meetingTurn && state.review?.verdict !== "PASS")
        throw new ManagerWorkConflict("ORGANIZATION_MEETING_TURN_REVIEW_REQUIRED");
      const action = this.validateOrganizationInitiativeAction(state, files);
      if (action && state.review?.verdict !== "PASS")
        throw new ManagerWorkConflict("ORGANIZATION_INITIATIVE_REVIEW_REQUIRED");
      const initiative = this.validateOrganizationInitiative(state, files);
      if (initiative && state.review?.verdict !== "PASS")
        throw new ManagerWorkConflict("ORGANIZATION_INITIATIVE_REVIEW_REQUIRED");
      const created = this.validateOrganizationTaskCreation(state, files);
      if (created && state.review?.verdict !== "PASS")
        throw new ManagerWorkConflict("ORGANIZATION_TASK_CREATION_REVIEW_REQUIRED");
      const delegated = this.validateOrganizationDelegation(state, files);
      if (delegated.length && state.review?.verdict !== "PASS")
        throw new ManagerWorkConflict("ORGANIZATION_DELEGATION_REVIEW_REQUIRED");
      for (const file of files.files) {
        const previous = this.sqlite
          .prepare("SELECT content FROM manager_work_files WHERE execution_id = ? AND name = ?")
          .get(id, file.name) as { content: string } | undefined;
        if (previous && previous.content !== file.content)
          throw new ManagerWorkConflict("ARTIFACT_CONFLICT");
        this.sqlite
          .prepare(
            "INSERT OR IGNORE INTO manager_work_files (execution_id, name, content) VALUES (?, ?, ?)"
          )
          .run(id, file.name, file.content);
      }
      this.publishOrganizationOutbox(state, files);
      this.runtime.markPublished(id);
      this.sqlite.exec("COMMIT");
      return files.files.map((file) => file.name);
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  /** Owner acceptance of a finished result. One immutable record, separate from
   * plan approval. Acceptance changes no file and publishes nothing. */
  acceptResult(
    id: string,
    ownerId: string,
    actorId: string,
    expectedVersion: number,
    role: "owner" | "editor" = "owner"
  ): ManagerWork {
    return this.transaction(() => {
      this.assertWritable(ownerId);
      const state = this.get(id, ownerId);
      if (!state) throw new ManagerWorkConflict("WORK_NOT_FOUND");
      const replay =
        Boolean(state.result_accepted_at) &&
        state.result_accepted_by === actorId &&
        state.result_accepted_from_version === expectedVersion;
      if (!Number.isSafeInteger(expectedVersion) || (state.version !== expectedVersion && !replay))
        throw new ManagerWorkConflict("STALE_WORK");
      if (state.status !== "completed" || state.stage !== "done")
        throw new ManagerWorkConflict("WORK_RESULT_NOT_READY");
      // A completion flag alone is not evidence that the modern result is still
      // available. Verify the complete published set in this same transaction.
      // Pre-checkpoint historical records retain their existing acceptance path.
      const modern =
        state.draft !== null ||
        this.hasExecutionCheckpoint(state) ||
        this.sqlite
          .prepare("SELECT 1 FROM work_artifact_versions WHERE work_id = ? LIMIT 1")
          .get(id);
      if (modern) {
        const files = state.draft?.files ?? [];
        const published = this.sqlite
          .prepare("SELECT name FROM manager_work_files WHERE execution_id = ?")
          .all(id) as { name: string }[];
        const versions = this.runtime.artifacts(state.project_id, ownerId, id);
        if (
          files.length === 0 ||
          new Set(files.map((file) => file.name)).size !== files.length ||
          published.length !== files.length ||
          versions.length !== files.length ||
          files.some((file) => this.file(id, ownerId, file.name) !== file.content)
        )
          throw new ManagerWorkConflict("ARTIFACT_INTEGRITY_MISMATCH");
      }
      // Repeat acceptance returns the verified record without a second event or version.
      if (state.result_accepted_at) return state;
      const next = structuredClone(state);
      next.result_accepted_at = new Date().toISOString();
      next.result_accepted_by = actorId;
      next.result_accepted_from_version = expectedVersion;
      return this.persist(
        next,
        role === "owner" ? "Результат принят владельцем" : "Результат принят участником проекта"
      );
    });
  }

  private hasExecutionCheckpoint(work: ManagerWork): boolean {
    // Acceptance can add the first checkpoint to a historical Work result.
    return Boolean(
      this.sqlite
        .prepare("SELECT 1 FROM work_checkpoints WHERE work_id = ? AND version <= ? LIMIT 1")
        .get(work.id, work.result_accepted_from_version ?? work.version)
    );
  }

  file(id: string, ownerId: string, name: string): string | null {
    const work = this.get(id, ownerId);
    if (work?.status !== "completed") return null;
    const row = this.sqlite
      .prepare("SELECT content FROM manager_work_files WHERE execution_id = ? AND name = ?")
      .get(id, name) as { content: string } | undefined;
    if (!row) return null;
    const version = this.sqlite
      .prepare("SELECT id FROM work_artifact_versions WHERE work_id = ? AND name = ?")
      .get(id, name) as { id: string } | undefined;
    if (version) {
      const artifact = this.runtime.verifiedArtifact(work.project_id, ownerId, version.id);
      if (!artifact || artifact.content !== row.content)
        throw new ManagerWorkConflict("ARTIFACT_INTEGRITY_MISMATCH");
      return artifact.content;
    }
    // Migration 26 deliberately did not invent versions/checkpoints for old
    // downloads. Modern work always has checkpoints: a missing version is not
    // permission to silently downgrade it to an unverified historical file.
    if (this.hasExecutionCheckpoint(work))
      throw new ManagerWorkConflict("ARTIFACT_INTEGRITY_MISMATCH");
    return row.content;
  }

  /** Revoke interrupted automatic organization grants before queue admission.
   * Existing immutable results and uncertain accounting remain untouched. */
  recoverOrganizationAutomation(): { initiatives: number; rounds: number; cycles: number } {
    return new StarsOrgStore(this.sqlite).recoverOrganizationAutomation();
  }

  recover(): number {
    const candidates = this.sqlite
      .prepare(
        "SELECT id, owner_id, version FROM manager_work WHERE json_extract(state_json, '$.status') = 'running'"
      )
      .all() as { id: string; owner_id: string; version: number }[];
    let recovered = 0;
    for (const candidate of candidates) {
      const changed = this.transaction(() => {
        const state = this.get(candidate.id, candidate.owner_id);
        // Another worker or owner may already have advanced this work since startup
        // took its snapshot. Do not overwrite it or abort recovery for later rows.
        if (
          state?.status !== "running" ||
          state.version !== candidate.version ||
          !this.ownerWritable(state.owner_id)
        )
          return false;
        // Publication commits files and immutable version flags together. A crash
        // after that commit may leave the work running; finish from durable proof,
        // without invoking the tool again or restoring any policy grant.
        const published =
          state.stage === "publish" &&
          state.draft?.files.length &&
          state.draft.files.every((file) => {
            const record = this.sqlite
              .prepare(
                "SELECT f.content, a.sha256, a.bytes FROM manager_work_files f JOIN work_artifact_versions a ON a.work_id = f.execution_id AND a.name = f.name WHERE f.execution_id = ? AND f.name = ? AND a.project_id = ? AND a.published = 1 AND a.content = f.content"
              )
              .get(state.id, file.name, state.project_id) as
              { content: string; sha256: string; bytes: number } | undefined;
            return (
              record?.content === file.content &&
              record.bytes === Buffer.byteLength(file.content, "utf8") &&
              record.sha256 === createHash("sha256").update(file.content, "utf8").digest("hex")
            );
          });
        if (published) {
          state.status = "completed";
          state.stage = "done";
          state.inflight_run_id = null;
          state.error_code = null;
          if (state.task_graph) {
            for (const task of state.task_graph.tasks)
              if (task.stage === "publish") task.status = "completed";
            state.task_graph.completed = state.task_graph.total;
            state.task_graph.waiting_decision = null;
            state.task_graph.next_task_id = null;
          }
          this.persist(
            state,
            "Завершено по подтверждённым сохранённым файлам; повтор не выполнялся",
            { includeDraft: false }
          );
          return true;
        }
        // An interrupted provider/tool operation must never be submitted twice.
        state.status = state.inflight_run_id || state.stage === "publish" ? "failed" : "paused";
        state.error_code = state.status === "failed" ? "RECOVERY_REQUIRED" : null;
        if (state.task_graph) {
          for (const task of state.task_graph.tasks) {
            if (task.stage === state.stage && task.status === "running")
              task.status = state.status === "failed" ? "failed" : "waiting";
          }
          state.task_graph.waiting_decision = state.status === "failed" ? "recovery" : "resume";
          state.task_graph.next_task_id =
            state.status === "failed" ? null : state.id + ":" + state.stage;
        }
        this.persist(state, "Процесс был прерван; автоматический повтор отключён", {
          includeDraft: false
        });
        return true;
      });
      if (changed) recovered++;
    }
    return recovered;
  }
}
