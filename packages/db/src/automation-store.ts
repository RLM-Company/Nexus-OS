import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  automationOccurrenceKey,
  eventDedupeKey,
  type AutomationTrigger,
  type AutomationRun,
  type AutomationRunStatus,
  type AutomationEvent,
  type AutomationExternalAction,
  type AutomationEventInbox,
  type CreateAutomationTrigger,
  type AutomationRunControl
} from "@cosmora/contracts";
import { automationTransaction } from "./project-automation-store.js";

export class AutomationRunError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type TriggerRow = {
  stars_generation: number;
  id: string;
  owner_id: string;
  project_id: string;
  workflow_id: string;
  definition_version: number;
  kind: AutomationTrigger["kind"];
  inputs_json: string;
  schedule_json: string | null;
  event_json: string | null;
  event_key: string | null;
  version_policy: "pinned" | "follow_latest";
  status: AutomationTrigger["status"];
  version: number;
  client_request_id: string;
  created_at: string;
  updated_at: string;
};
type RunRow = {
  stars_mission_id: string | null;
  stars_unavailable: number;
  id: string;
  trigger_id: string;
  owner_id: string;
  project_id: string;
  workflow_id: string;
  definition_version: number;
  dag_id: string | null;
  occurrence_key: string;
  event_key: string | null;
  kind: AutomationRun["kind"];
  status: AutomationRunStatus;
  node_id: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  attempt: number;
  error_code: string | null;
  error_reason: string | null;
  confirmation_id: string | null;
  external_action_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};
type EventRow = {
  id: string;
  run_id: string;
  owner_id: string;
  at: string;
  kind: string;
  reason: string;
  actor: string;
};
type InboxRow = {
  id: string;
  owner_id: string;
  receipt_id: string;
  event_key: string;
  source: string;
  event_type: string;
  event_id: string;
  workflow_id: string;
  definition_version: number;
  project_id: string;
  status: "accepted" | "duplicate" | "rejected";
  reason: string;
  trigger_id: string | null;
  run_id: string | null;
  received_at: string;
  body_json: string;
};
type ActionRow = {
  id: string;
  owner_id: string;
  run_id: string;
  trigger_id: string;
  connector: string;
  operation: string;
  operation_key: string;
  status: AutomationExternalAction["status"];
  confirmation_id: string | null;
  created_at: string;
  updated_at: string;
};

const triggerView = (row: TriggerRow): AutomationTrigger => {
  const schedule = row.schedule_json ? (JSON.parse(row.schedule_json) as unknown) : undefined;
  const event = row.event_json ? (JSON.parse(row.event_json) as unknown) : undefined;
  return {
    id: row.id,
    owner_id: row.owner_id,
    project_id: row.project_id,
    workflow_id: row.workflow_id,
    definition_version: row.definition_version,
    kind: row.kind,
    inputs: JSON.parse(row.inputs_json) as AutomationTrigger["inputs"],
    ...(schedule !== undefined ? { schedule: schedule as AutomationTrigger["schedule"] } : {}),
    ...(event !== undefined ? { event: event as AutomationTrigger["event"] } : {}),
    ...(row.stars_generation % 2 === 1 ? { stars_on_success: true } : {}),
    version_policy: row.version_policy,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    version: row.version
  } as AutomationTrigger;
};
const runView = (row: RunRow): AutomationRun => ({
  id: row.id,
  trigger_id: row.trigger_id,
  owner_id: row.owner_id,
  project_id: row.project_id,
  workflow_id: row.workflow_id,
  definition_version: row.definition_version,
  ...(row.stars_mission_id ? { stars_mission_id: row.stars_mission_id } : {}),
  ...(row.stars_unavailable ? { stars_unavailable: true } : {}),
  ...(row.dag_id ? { dag_id: row.dag_id } : {}),
  occurrence_key: row.occurrence_key,
  ...(row.event_key ? { event_key: row.event_key } : {}),
  kind: row.kind,
  status: row.status,
  ...(row.node_id ? { node_id: row.node_id } : {}),
  ...(row.lease_owner ? { lease_owner: row.lease_owner } : {}),
  ...(row.lease_expires_at ? { lease_expires_at: row.lease_expires_at } : {}),
  attempt: row.attempt,
  ...(row.error_code ? { error_code: row.error_code } : {}),
  ...(row.error_reason ? { error_reason: row.error_reason } : {}),
  ...(row.confirmation_id ? { confirmation_id: row.confirmation_id } : {}),
  ...(row.external_action_id ? { external_action_id: row.external_action_id } : {}),
  created_at: row.created_at,
  updated_at: row.updated_at,
  version: row.version
});
const actionView = (row: ActionRow): AutomationExternalAction => ({
  id: row.id,
  owner_id: row.owner_id,
  run_id: row.run_id,
  trigger_id: row.trigger_id,
  connector: row.connector,
  operation: row.operation,
  operation_key: row.operation_key,
  status: row.status,
  ...(row.confirmation_id ? { confirmation_id: row.confirmation_id } : {}),
  created_at: row.created_at,
  updated_at: row.updated_at
});

/** Automation persistence. Every write is owner/project scoped, versioned (CAS)
 * and fenced by the same data-lifecycle predicates as WorkflowStore. */
export class AutomationStore {
  constructor(
    private readonly sql: DatabaseSync,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  private assertWritable(owner: string, project: string): void {
    if (
      !this.sql
        .prepare(
          "SELECT 1 FROM projects WHERE id=? AND owner_id=? AND status IN ('DRAFT','ACTIVE')"
        )
        .get(project, owner)
    )
      throw new AutomationRunError("PROJECT_NOT_FOUND");
    if (
      this.sql
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(owner) ||
      this.sql.prepare("SELECT 1 FROM work_owner_fences WHERE owner_id=? AND fenced=1").get(owner)
    )
      throw new AutomationRunError("OWNER_DATA_FENCED");
  }

  createTrigger(
    owner: string,
    project: string,
    actor: string,
    input: CreateAutomationTrigger
  ): AutomationTrigger {
    return automationTransaction(this.sql, () => {
      this.assertWritable(owner, project);
      const previous = this.sql
        .prepare("SELECT * FROM automation_triggers WHERE owner_id=? AND client_request_id=?")
        .get(owner, input.client_request_id) as TriggerRow | undefined;
      const eventKey = input.event
        ? eventDedupeKey(input.event.source, input.event.event_id)
        : null;
      if (previous) {
        const same =
          previous.project_id === project &&
          previous.workflow_id === input.workflow_id &&
          previous.definition_version === input.definition_version &&
          previous.kind === input.kind &&
          previous.inputs_json === JSON.stringify(input.inputs) &&
          isDeepStrictEqual(triggerView(previous).event, input.event) &&
          previous.version_policy === (input.version_policy ?? "pinned") &&
          (previous.schedule_json ?? null) ===
            (input.schedule ? JSON.stringify(input.schedule) : null);
        if (!same) throw new AutomationRunError("IDEMPOTENCY_CONFLICT");
        return triggerView(previous);
      }
      // One event identity per owner: a repeated connector event returns the
      // existing trigger and never creates a second run.
      if (eventKey) {
        const byEvent = this.sql
          .prepare("SELECT * FROM automation_triggers WHERE owner_id=? AND event_key=?")
          .get(owner, eventKey) as TriggerRow | undefined;
        if (byEvent) {
          const saved = triggerView(byEvent);
          if (
            saved.project_id !== project ||
            saved.workflow_id !== input.workflow_id ||
            saved.definition_version !== input.definition_version ||
            saved.kind !== input.kind ||
            !isDeepStrictEqual(saved.event, input.event) ||
            !isDeepStrictEqual(saved.inputs, input.inputs)
          )
            throw new AutomationRunError("EVENT_BINDING_CONFLICT");
          return saved;
        }
      }
      const id = randomUUID(),
        at = this.now();
      this.sql
        .prepare(
          `INSERT INTO automation_triggers
           (id,owner_id,project_id,workflow_id,definition_version,kind,version_policy,inputs_json,schedule_json,event_json,event_key,status,version,client_request_id,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          owner,
          project,
          input.workflow_id,
          input.definition_version,
          input.kind,
          input.version_policy ?? "pinned",
          JSON.stringify(input.inputs),
          input.schedule ? JSON.stringify(input.schedule) : null,
          input.event ? JSON.stringify(input.event) : null,
          eventKey,
          "enabled",
          1,
          input.client_request_id,
          at,
          at
        );
      void actor;
      return this.getTrigger(owner, id)!;
    });
  }

  getTrigger(owner: string, id: string): AutomationTrigger | null {
    const row = this.sql
      .prepare("SELECT * FROM automation_triggers WHERE id=? AND owner_id=?")
      .get(id, owner) as TriggerRow | undefined;
    return row ? triggerView(row) : null;
  }

  listTriggers(owner: string, project?: string, workflowId?: string): AutomationTrigger[] {
    const rows = this.sql
      .prepare(
        `SELECT * FROM automation_triggers
         WHERE owner_id=? AND (? IS NULL OR project_id=?) AND (? IS NULL OR workflow_id=?)
         ORDER BY updated_at DESC, id LIMIT 200`
      )
      .all(
        owner,
        project ?? null,
        project ?? null,
        workflowId ?? null,
        workflowId ?? null
      ) as TriggerRow[];
    return rows.map(triggerView);
  }

  setStarsHandoff(owner: string, id: string, version: number, enabled: boolean): AutomationTrigger {
    return automationTransaction(this.sql, () => {
      const current = this.getTrigger(owner, id);
      if (!current) throw new AutomationRunError("TRIGGER_NOT_FOUND");
      this.assertWritable(owner, current.project_id);
      if (current.version !== version) throw new AutomationRunError("STALE_TRIGGER");
      if (enabled && current.status !== "enabled") throw new AutomationRunError("TRIGGER_DISABLED");
      if (Boolean(current.stars_on_success) === enabled) return current;
      this.sql
        .prepare(
          "UPDATE automation_triggers SET stars_generation=stars_generation+1, version=version+1, updated_at=? WHERE owner_id=? AND id=? AND version=?"
        )
        .run(this.now(), owner, id, version);
      return this.getTrigger(owner, id)!;
    });
  }

  controlTrigger(
    owner: string,
    project: string,
    id: string,
    expectedVersion: number,
    status: AutomationTrigger["status"],
    scheduleExhausted = false
  ): AutomationTrigger {
    return automationTransaction(this.sql, () => {
      this.assertWritable(owner, project);
      const current = this.getTrigger(owner, id);
      if (!current || current.project_id !== project)
        throw new AutomationRunError("TRIGGER_NOT_FOUND");
      if (current.version !== expectedVersion) throw new AutomationRunError("STALE_TRIGGER");
      const result = this.sql
        .prepare(
          `UPDATE automation_triggers SET status=?, version=?, updated_at=?, stars_generation=stars_generation + (stars_generation % 2)*?
           WHERE id=? AND owner_id=? AND version=?`
        )
        .run(
          status,
          expectedVersion + 1,
          this.now(),
          status === "enabled" || scheduleExhausted ? 0 : 1,
          id,
          owner,
          expectedVersion
        );
      if (!result.changes) throw new AutomationRunError("STALE_TRIGGER");
      return this.getTrigger(owner, id)!;
    });
  }

  /** Create-or-return one run per trigger occurrence; the occurrence key is
   * globally unique per owner, so replayed events/schedule ticks cannot double-execute. */
  enqueue(
    owner: string,
    project: string,
    trigger: AutomationTrigger,
    actor: string,
    options: { eventKey?: string; dueAt?: string; confirmationRequired?: boolean } = {}
  ): AutomationRun {
    return automationTransaction(this.sql, () => {
      this.assertWritable(owner, project);
      if (trigger.status !== "enabled") throw new AutomationRunError("TRIGGER_DISABLED");
      const occurrenceKey = automationOccurrenceKey({
        triggerId: trigger.id,
        kind: trigger.kind,
        ...(options.dueAt !== undefined ? { dueAt: options.dueAt } : {}),
        ...(trigger.event?.source !== undefined ? { source: trigger.event.source } : {}),
        ...(trigger.event?.event_id !== undefined ? { eventId: trigger.event.event_id } : {})
      });
      const existing = this.sql
        .prepare("SELECT * FROM automation_runs WHERE owner_id=? AND occurrence_key=?")
        .get(owner, occurrenceKey) as RunRow | undefined;
      if (existing) return runView(existing);
      const id = randomUUID(),
        at = this.now();
      this.sql
        .prepare(
          `INSERT INTO automation_runs
           (id,trigger_id,owner_id,project_id,workflow_id,definition_version,dag_id,occurrence_key,event_key,kind,status,node_id,lease_owner,lease_expires_at,attempt,error_code,error_reason,confirmation_id,external_action_id,version,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          trigger.id,
          owner,
          project,
          trigger.workflow_id,
          trigger.definition_version,
          null,
          occurrenceKey,
          options.eventKey ?? null,
          trigger.kind,
          options.confirmationRequired ? "awaiting_confirmation" : "queued",
          null,
          null,
          null,
          0,
          null,
          null,
          null,
          null,
          1,
          at,
          at
        );
      this.sql
        .prepare(
          `UPDATE automation_runs SET stars_generation=COALESCE((
      SELECT stars_generation FROM automation_triggers WHERE owner_id=? AND project_id=? AND id=? AND status='enabled' AND definition_version=?
      ),0) WHERE id=? AND owner_id=?`
        )
        .run(owner, project, trigger.id, trigger.definition_version, id, owner);
      this.recordEvent(id, owner, "queued", `Occurrence ${occurrenceKey}`, actor);
      return this.getRun(owner, id)!;
    });
  }

  getRun(owner: string, id: string): AutomationRun | null {
    const row = this.sql
      .prepare("SELECT * FROM automation_runs WHERE id=? AND owner_id=?")
      .get(id, owner) as RunRow | undefined;
    return row ? runView(row) : null;
  }

  listRuns(owner: string, project?: string, triggerId?: string): AutomationRun[] {
    const rows = this.sql
      .prepare(
        `SELECT * FROM automation_runs
         WHERE owner_id=? AND (? IS NULL OR project_id=?) AND (? IS NULL OR trigger_id=?)
         ORDER BY created_at DESC, id LIMIT 200`
      )
      .all(
        owner,
        project ?? null,
        project ?? null,
        triggerId ?? null,
        triggerId ?? null
      ) as RunRow[];
    return rows.map(runView);
  }

  /** Cross-owner scan for the server scheduler: enabled schedule triggers whose
   * stored due_at has passed. Read-only; fences and due re-checks stay in the
   * per-owner collect/claim methods, so a stale scan cannot double-run. */
  listDueScheduleTriggers(limit = 100): AutomationTrigger[] {
    const rows = this.sql
      .prepare(
        `SELECT * FROM automation_triggers
         WHERE kind='schedule' AND status='enabled'
           AND schedule_json IS NOT NULL AND json_valid(schedule_json)
           AND json_extract(schedule_json,'$.due_at') IS NOT NULL
           AND json_extract(schedule_json,'$.due_at') <= ?
         ORDER BY json_extract(schedule_json,'$.due_at') ASC, id ASC LIMIT ?`
      )
      .all(new Date().toISOString(), limit) as TriggerRow[];
    return rows.map(triggerView);
  }

  /** Cross-owner scan for the server scheduler: queued runs plus claimed/running
   * runs whose lease has expired (crashed worker). CAS claim keeps two workers
   * from starting the same run; fences are enforced on claim. */
  listRunsWithExpiredLeases(limit = 200): AutomationRun[] {
    const rows = this.sql
      .prepare(
        `SELECT * FROM automation_runs
         WHERE status='queued'
            OR (status IN ('claimed','running')
                AND (lease_expires_at IS NULL OR lease_expires_at<=?))
         ORDER BY created_at ASC, id ASC LIMIT ?`
      )
      .all(new Date().toISOString(), limit) as RunRow[];
    return rows.map(runView);
  }

  /** Cross-owner scan: queued/claimed/running runs that may need reconciliation. */
  listActiveRuns(limit = 200): AutomationRun[] {
    const rows = this.sql
      .prepare(
        `SELECT * FROM automation_runs
         WHERE status IN ('queued','claimed','running')
         ORDER BY created_at ASC, id ASC LIMIT ?`
      )
      .all(limit) as RunRow[];
    return rows.map(runView);
  }

  /** Lease claim. Only one server process can own a queued run until the lease expires. */
  claim(
    owner: string,
    id: string,
    leaseOwner: string,
    leaseMs: number,
    actor: string
  ): AutomationRun | null {
    return automationTransaction(this.sql, () => {
      this.assertWritable(owner, this.runProject(owner, id));
      const current = this.getRun(owner, id);
      if (!current || current.status !== "queued") return null;
      const until = new Date(Date.parse(this.now()) + leaseMs).toISOString();
      const result = this.sql
        .prepare(
          `UPDATE automation_runs SET status='claimed', lease_owner=?, lease_expires_at=?,
           attempt=attempt+1, version=version+1, updated_at=?
           WHERE id=? AND owner_id=? AND version=? AND status='queued'`
        )
        .run(leaseOwner, until, this.now(), id, owner, current.version);
      if (!result.changes) return null;
      this.recordEvent(id, owner, "claimed", `Lease ${leaseOwner} until ${until}`, actor);
      return this.getRun(owner, id)!;
    });
  }

  private runProject(owner: string, id: string): string {
    const row = this.sql
      .prepare("SELECT project_id FROM automation_runs WHERE id=? AND owner_id=?")
      .get(id, owner) as { project_id: string } | undefined;
    if (!row) throw new AutomationRunError("RUN_NOT_FOUND");
    return row.project_id;
  }

  /** Reconcile leases after restart: only claimed/running runs with an expired
   * lease become queued again; external actions remain untouched. */
  recoverExpiredLeases(owner: string, actor = "system"): AutomationRun[] {
    return automationTransaction(this.sql, () => {
      const now = this.now();
      const rows = this.sql
        .prepare(
          `SELECT * FROM automation_runs WHERE owner_id=? AND status IN ('claimed','running')
           AND (lease_expires_at IS NULL OR lease_expires_at<=?)`
        )
        .all(owner, now) as RunRow[];
      const recovered: AutomationRun[] = [];
      for (const row of rows) {
        const result = this.sql
          .prepare(
            `UPDATE automation_runs SET status='queued', lease_owner=NULL, lease_expires_at=NULL,
             version=version+1, updated_at=? WHERE id=? AND owner_id=? AND version=?`
          )
          .run(now, row.id, owner, row.version);
        if (result.changes) {
          this.recordEvent(
            row.id,
            owner,
            "lease_expired",
            "Lease expired; queued for recovery",
            actor
          );
          recovered.push(this.getRun(owner, row.id)!);
        }
      }
      return recovered;
    });
  }

  /** CAS state transition with optional reason/error. */
  transition(
    owner: string,
    id: string,
    expectedVersion: number,
    next: {
      status: AutomationRunStatus;
      reason?: string;
      errorCode?: string;
      errorReason?: string;
      dagId?: string | null;
      nodeId?: string | null;
      leaseOwner?: string | null;
      leaseExpiresAt?: string | null;
      confirmationId?: string | null;
      externalActionId?: string | null;
      actor?: string;
    }
  ): AutomationRun {
    return automationTransaction(this.sql, () => {
      const current = this.getRun(owner, id);
      if (!current) throw new AutomationRunError("RUN_NOT_FOUND");
      this.assertWritable(owner, current.project_id);
      const result = this.sql
        .prepare(
          `UPDATE automation_runs SET status=?, version=version+1, updated_at=?,
           error_code=?, error_reason=?, dag_id=?, node_id=?, lease_owner=?, lease_expires_at=?,
           confirmation_id=?, external_action_id=?
           WHERE id=? AND owner_id=? AND version=?`
        )
        .run(
          next.status,
          this.now(),
          next.errorCode ?? null,
          next.errorReason ?? null,
          (next.dagId === undefined ? current.dag_id : next.dagId) ?? null,
          (next.nodeId === undefined ? current.node_id : next.nodeId) ?? null,
          (next.leaseOwner === undefined ? current.lease_owner : next.leaseOwner) ?? null,
          (next.leaseExpiresAt === undefined ? current.lease_expires_at : next.leaseExpiresAt) ??
            null,
          (next.confirmationId === undefined ? current.confirmation_id : next.confirmationId) ??
            null,
          (next.externalActionId === undefined
            ? current.external_action_id
            : next.externalActionId) ?? null,
          id,
          owner,
          expectedVersion
        );
      if (!result.changes) throw new AutomationRunError("STALE_RUN");
      this.recordEvent(
        id,
        owner,
        next.status,
        next.reason ?? next.errorReason ?? "Transition",
        next.actor ?? "system"
      );
      return this.getRun(owner, id)!;
    });
  }

  recordEvent(
    runId: string,
    owner: string,
    kind: string,
    reason: string,
    actor: string
  ): AutomationEvent {
    const id = randomUUID(),
      at = this.now();
    this.sql
      .prepare(
        "INSERT INTO automation_events(id,run_id,owner_id,at,kind,reason,actor) VALUES(?,?,?,?,?,?,?)"
      )
      .run(id, runId, owner, at, kind, reason.slice(0, 500), actor.slice(0, 128));
    return { id, run_id: runId, owner_id: owner, at, kind, reason: reason.slice(0, 500), actor };
  }

  // Commit success and the opt-in draft together. Failure of the optional
  // consumer must never turn a completed Work task into a retry.
  finishWithStars(
    owner: string,
    run: AutomationRun,
    actor: string,
    prepare: () => string | null
  ): AutomationRun {
    return automationTransaction(this.sql, () => {
      const done = this.transition(owner, run.id, run.version, {
        status: "succeeded",
        reason: "Published artifact bytes verified against immutable expectations",
        actor
      });
      const opted = this.sql
        .prepare(
          `SELECT 1 FROM automation_runs r JOIN automation_triggers t ON t.id=r.trigger_id
      AND t.owner_id=r.owner_id AND t.project_id=r.project_id AND t.workflow_id=r.workflow_id AND t.definition_version=r.definition_version
      WHERE r.owner_id=? AND r.id=? AND t.stars_generation=r.stars_generation AND r.stars_generation % 2=1`
        )
        .get(owner, run.id);
      if (!opted) return done;
      let id: string | null = null;
      try {
        id = automationTransaction(this.sql, prepare);
      } catch {
        // A savepoint rolls back any partial mission and its audit event.
      }
      this.sql
        .prepare(
          "UPDATE automation_runs SET stars_mission_id=?,stars_unavailable=? WHERE owner_id=? AND id=?"
        )
        .run(id, id ? 0 : 1, owner, run.id);
      return this.getRun(owner, run.id)!;
    });
  }

  recordStarsConsumer(
    owner: string,
    runId: string,
    missionId: string,
    actor: string,
    save: (recorded: boolean) => void
  ): void {
    automationTransaction(this.sql, () => {
      const run = this.getRun(owner, runId);
      if (!run || run.status !== "succeeded") throw new AutomationRunError("RUN_NOT_SUCCEEDED");
      this.assertWritable(owner, run.project_id);
      const event = this.sql
        .prepare(
          "SELECT 1 FROM automation_events WHERE owner_id=? AND run_id=? AND kind='stars_mission_consumer' AND reason=?"
        )
        .get(owner, runId, missionId);
      save(Boolean(event));
      if (!event) this.recordEvent(runId, owner, "stars_mission_consumer", missionId, actor);
    });
  }

  events(owner: string, runId: string): AutomationEvent[] {
    if (!this.getRun(owner, runId)) throw new AutomationRunError("RUN_NOT_FOUND");
    return (
      this.sql
        .prepare(
          "SELECT * FROM automation_events WHERE run_id=? AND owner_id=? ORDER BY at, id LIMIT 500"
        )
        .all(runId, owner) as EventRow[]
    ).map((row) => ({
      id: row.id,
      run_id: row.run_id,
      owner_id: row.owner_id,
      at: row.at,
      kind: row.kind,
      reason: row.reason,
      actor: row.actor
    }));
  }

  /** Create a pending external action. Retry always reuses the same operation_key. */
  externalAction(input: {
    owner: string;
    runId: string;
    triggerId: string;
    connector: string;
    operation: string;
    operationKey: string;
    confirmationId?: string;
  }): AutomationExternalAction {
    return automationTransaction(this.sql, () => {
      const existing = this.sql
        .prepare("SELECT * FROM automation_external_actions WHERE owner_id=? AND operation_key=?")
        .get(input.owner, input.operationKey) as ActionRow | undefined;
      if (existing) return actionView(existing);
      const id = randomUUID(),
        at = this.now();
      this.sql
        .prepare(
          `INSERT INTO automation_external_actions
           (id,owner_id,run_id,trigger_id,connector,operation,operation_key,status,confirmation_id,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          input.owner,
          input.runId,
          input.triggerId,
          input.connector,
          input.operation,
          input.operationKey,
          "pending",
          input.confirmationId ?? null,
          at,
          at
        );
      return this.getExternalAction(input.owner, id)!;
    });
  }

  getExternalAction(owner: string, id: string): AutomationExternalAction | null {
    const row = this.sql
      .prepare("SELECT * FROM automation_external_actions WHERE id=? AND owner_id=?")
      .get(id, owner) as ActionRow | undefined;
    return row ? actionView(row) : null;
  }

  externalActionByKey(owner: string, operationKey: string): AutomationExternalAction | null {
    const row = this.sql
      .prepare("SELECT * FROM automation_external_actions WHERE owner_id=? AND operation_key=?")
      .get(owner, operationKey) as ActionRow | undefined;
    return row ? actionView(row) : null;
  }

  /** Mark unknown only after a real attempt with an unconfirmed result.
   * Never silently flips to verified or retries. */
  markExternalUnknown(owner: string, id: string, actor = "system"): AutomationExternalAction {
    return automationTransaction(this.sql, () => {
      const current = this.getExternalAction(owner, id);
      if (!current || current.status === "verified")
        throw new AutomationRunError("EXTERNAL_ACTION_NOT_FOUND");
      const result = this.sql
        .prepare(
          "UPDATE automation_external_actions SET status='unknown', updated_at=? WHERE id=? AND owner_id=? AND status IN ('pending','unknown')"
        )
        .run(this.now(), id, owner);
      if (!result.changes) throw new AutomationRunError("EXTERNAL_ACTION_TERMINAL");
      const run = this.getRun(owner, current.run_id);
      if (
        run &&
        !["cancelled", "succeeded", "failed", "unknown_external"].includes(run.status) &&
        (!run.external_action_id || run.external_action_id === id)
      )
        this.transition(owner, run.id, run.version, {
          status: "unknown_external",
          reason: "External result unknown; verification required before any retry",
          externalActionId: id,
          actor
        });
      return this.getExternalAction(owner, id)!;
    });
  }

  /** Verification is supplied by the connector after a real check. */
  verifyExternal(
    owner: string,
    id: string,
    verified: boolean,
    actor: string
  ): AutomationExternalAction {
    return automationTransaction(this.sql, () => {
      const current = this.getExternalAction(owner, id);
      if (!current || !["pending", "unknown"].includes(current.status))
        throw new AutomationRunError("EXTERNAL_ACTION_TERMINAL");
      const status = verified ? "verified" : "failed";
      this.sql
        .prepare(
          "UPDATE automation_external_actions SET status=?, updated_at=? WHERE id=? AND owner_id=?"
        )
        .run(status, this.now(), id, owner);
      const run = this.getRun(owner, current.run_id);
      if (run && run.status === "unknown_external")
        this.transition(owner, run.id, run.version, {
          status: verified ? "succeeded" : "failed",
          reason: verified ? "External result verified" : "External result confirmed failed",
          ...(verified ? {} : { errorCode: "EXTERNAL_ACTION_FAILED" }),
          actor
        });
      return this.getExternalAction(owner, id)!;
    });
  }

  /** Persist an advanced schedule due date without touching status. */
  updateScheduleDue(
    owner: string,
    id: string,
    expectedVersion: number,
    nextDueAt: string
  ): AutomationTrigger {
    return automationTransaction(this.sql, () => {
      const current = this.getTrigger(owner, id);
      if (!current || !current.schedule) throw new AutomationRunError("TRIGGER_NOT_FOUND");
      if (current.version !== expectedVersion) throw new AutomationRunError("STALE_TRIGGER");
      const schedule = { ...current.schedule, due_at: nextDueAt };
      const result = this.sql
        .prepare(
          "UPDATE automation_triggers SET schedule_json=?, version=version+1, updated_at=? WHERE id=? AND owner_id=? AND version=?"
        )
        .run(JSON.stringify(schedule), this.now(), id, owner, expectedVersion);
      if (!result.changes) throw new AutomationRunError("STALE_TRIGGER");
      return this.getTrigger(owner, id)!;
    });
  }

  /** Convenience: apply a simple run control with CAS. */
  controlRun(owner: string, id: string, input: AutomationRunControl, actor: string): AutomationRun {
    const current = this.getRun(owner, id);
    if (!current) throw new AutomationRunError("RUN_NOT_FOUND");
    if (current.version !== input.expected_version) throw new AutomationRunError("STALE_RUN");
    const status: Record<string, AutomationRunStatus> = {
      run: "queued",
      pause: "queued",
      resume: "queued",
      cancel: "cancelled",
      confirm: "queued",
      verify_external: current.status
    };
    if (input.action === "verify_external" && current.external_action_id) {
      if (input.verified === undefined)
        throw new AutomationRunError("EXTERNAL_VERIFICATION_REQUIRED");
      this.verifyExternal(owner, current.external_action_id, input.verified, actor);
      return this.getRun(owner, id)!;
    }
    const next = status[input.action];
    if (!next) throw new AutomationRunError("INVALID_ACTION");
    if (input.action === "confirm" && current.status !== "awaiting_confirmation")
      throw new AutomationRunError("NOT_AWAITING_CONFIRMATION");
    if (input.action !== "confirm" && input.action !== "cancel" && current.status === "cancelled")
      throw new AutomationRunError("RUN_CANCELLED");
    return this.transition(owner, id, current.version, {
      status: next,
      reason: input.reason ?? `Control ${input.action}`,
      actor
    });
  }

  /** Record an event receipt before any workflow lookup. The unique
   * (owner, event_key) index guarantees at most one accepted run per event. */
  recordEventReceipt(input: {
    owner: string;
    project: string;
    receiptId: string;
    source: string;
    eventType: string;
    eventId: string;
    workflowId: string;
    definitionVersion: number;
    body: unknown;
  }): { receipt: AutomationEventInbox; created: boolean; existing: AutomationEventInbox | null } {
    return automationTransaction(this.sql, () => {
      this.assertWritable(input.owner, input.project);
      const eventKey = eventDedupeKey(input.source, input.eventId);
      const existing = this.sql
        .prepare("SELECT * FROM automation_event_inbox WHERE owner_id=? AND event_key=?")
        .get(input.owner, eventKey) as InboxRow | undefined;
      if (existing) {
        if (
          existing.workflow_id !== input.workflowId ||
          existing.definition_version !== input.definitionVersion
        )
          throw new AutomationRunError("EVENT_BINDING_CONFLICT");
        return {
          receipt: this.eventInboxView(existing),
          created: false,
          existing: this.eventInboxView(existing)
        };
      }
      const id = randomUUID(),
        at = this.now();
      const bodyJson = JSON.stringify(input.body ?? {});
      if (bodyJson.length > 20000) throw new AutomationRunError("EVENT_BODY_TOO_LARGE");
      this.sql
        .prepare(
          `INSERT INTO automation_event_inbox
           (id,owner_id,receipt_id,event_key,source,event_type,event_id,workflow_id,definition_version,project_id,status,reason,trigger_id,run_id,received_at,body_json)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          input.owner,
          input.receiptId,
          eventKey,
          input.source,
          input.eventType,
          input.eventId,
          input.workflowId,
          input.definitionVersion,
          input.project,
          "accepted",
          "Event accepted for processing",
          null,
          null,
          at,
          bodyJson
        );
      return { receipt: this.getEventReceipt(input.owner, id)!, created: true, existing: null };
    });
  }

  private eventInboxView(row: InboxRow): AutomationEventInbox {
    return {
      id: row.id,
      owner_id: row.owner_id,
      receipt_id: row.receipt_id,
      event_key: row.event_key,
      source: row.source,
      event_type: row.event_type,
      event_id: row.event_id,
      workflow_id: row.workflow_id,
      definition_version: row.definition_version,
      project_id: row.project_id,
      status: row.status,
      reason: row.reason,
      ...(row.trigger_id ? { trigger_id: row.trigger_id } : {}),
      ...(row.run_id ? { run_id: row.run_id } : {}),
      received_at: row.received_at,
      body_json: row.body_json
    };
  }

  getEventReceipt(owner: string, id: string): AutomationEventInbox | null {
    const row = this.sql
      .prepare("SELECT * FROM automation_event_inbox WHERE id=? AND owner_id=?")
      .get(id, owner) as InboxRow | undefined;
    return row ? this.eventInboxView(row) : null;
  }

  getEventReceiptByKey(owner: string, eventKey: string): AutomationEventInbox | null {
    const row = this.sql
      .prepare("SELECT * FROM automation_event_inbox WHERE owner_id=? AND event_key=?")
      .get(owner, eventKey) as InboxRow | undefined;
    return row ? this.eventInboxView(row) : null;
  }

  listEventReceipts(owner: string, project?: string): AutomationEventInbox[] {
    const rows = this.sql
      .prepare(
        `SELECT * FROM automation_event_inbox
         WHERE owner_id=? AND (? IS NULL OR project_id=?)
         ORDER BY received_at DESC, id LIMIT 200`
      )
      .all(owner, project ?? null, project ?? null) as InboxRow[];
    return rows.map((row) => this.eventInboxView(row));
  }

  /** Link a receipt to the exact trigger/run it produced. */
  linkEventReceipt(
    owner: string,
    id: string,
    triggerId: string,
    runId: string,
    actor: string
  ): AutomationEventInbox {
    const current = this.getEventReceipt(owner, id);
    if (!current) throw new AutomationRunError("EVENT_RECEIPT_NOT_FOUND");
    this.sql
      .prepare(
        "UPDATE automation_event_inbox SET trigger_id=?, run_id=?, status='accepted', reason=? WHERE id=? AND owner_id=?"
      )
      .run(triggerId, runId, `Accepted by ${actor}`, id, owner);
    return this.getEventReceipt(owner, id)!;
  }

  markEventReceipt(
    owner: string,
    id: string,
    status: "rejected" | "duplicate",
    reason: string
  ): AutomationEventInbox {
    const current = this.getEventReceipt(owner, id);
    if (!current) throw new AutomationRunError("EVENT_RECEIPT_NOT_FOUND");
    this.sql
      .prepare(
        "UPDATE automation_event_inbox SET status=?, reason=? WHERE id=? AND owner_id=? AND status='accepted'"
      )
      .run(status, reason.slice(0, 500), id, owner);
    return this.getEventReceipt(owner, id)!;
  }

  /** Explicit version change with reason, recorded in the trigger's own journal. */
  changeTriggerVersion(
    owner: string,
    project: string,
    id: string,
    expectedVersion: number,
    definitionVersion: number,
    policy: "pinned" | "follow_latest",
    reason: string
  ): AutomationTrigger {
    return automationTransaction(this.sql, () => {
      this.assertWritable(owner, project);
      const current = this.getTrigger(owner, id);
      if (!current || current.project_id !== project)
        throw new AutomationRunError("TRIGGER_NOT_FOUND");
      if (current.version !== expectedVersion) throw new AutomationRunError("STALE_TRIGGER");
      const result = this.sql
        .prepare(
          `UPDATE automation_triggers SET stars_generation=stars_generation+(stars_generation % 2), definition_version=?, version_policy=?, last_change_reason=?, version=version+1, updated_at=?
           WHERE id=? AND owner_id=? AND version=?`
        )
        .run(
          definitionVersion,
          policy,
          reason.slice(0, 500),
          this.now(),
          id,
          owner,
          expectedVersion
        );
      if (!result.changes) throw new AutomationRunError("STALE_TRIGGER");
      return this.getTrigger(owner, id)!;
    });
  }
}
