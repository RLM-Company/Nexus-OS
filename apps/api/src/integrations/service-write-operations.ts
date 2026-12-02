import { randomUUID } from "node:crypto";
import {
  AutomationStore,
  automationTransaction,
  ManagerWorkStore,
  WorkflowStore
} from "@cosmora/db";
import type { ServiceAccounts } from "./oauth-runtime.js";
import type { GrantContext, Scope } from "./oauth-store.js";
import { googleWriteAdapter, type WriteSnapshot } from "./google-write-adapter.js";
import { integrationArgumentHash } from "../integration-request-key.js";

export type WriteArguments = {
  target_id: string;
  value: boolean;
  workflow?: { id: string; version: number };
  work_result?: { id: string; version: number };
};
type Status =
  "preview" | "running" | "uncertain" | "completed" | "observed" | "rejected" | "cancelled";
type Row = {
  id: string;
  owner_id: string;
  project_id: string;
  service: Scope["service"];
  request_id: string;
  connection_id: string;
  owner_epoch: number;
  argument_version: number;
  arguments_json: string;
  snapshot_json: string;
  status: Status;
  reason: string | null;
  provider_acknowledged: number;
  inbox_id: string | null;
  created_at: string;
  updated_at: string;
};

const previewLifetimeMs = 15 * 60_000;
const dispatchGraceMs = 60_000;
const previewIsCurrent = (row: Row) => Date.now() - Date.parse(row.updated_at) < previewLifetimeMs;
const authorizationFailure = (error: unknown) =>
  error instanceof Error &&
  [
    "SERVICE_RECONNECT_REQUIRED",
    "SERVICE_CONNECTION_CHANGED",
    "SERVICE_WRITE_SCOPE_REQUIRED"
  ].includes(error.message)
    ? error.message
    : null;
const argsFor = (row: Row) => JSON.parse(row.arguments_json) as WriteArguments;
type VerifiedReadback = WriteSnapshot & { observed_at: string };
const snapshotFor = (row: Row) =>
  JSON.parse(row.snapshot_json) as WriteSnapshot & { readback?: VerifiedReadback };
const view = (row: Row) => ({
  operation_id: row.id,
  receipt_url: `/?surface=apps#integration_project=${encodeURIComponent(row.project_id)}&service_write=${row.id}`,
  request_id: row.request_id,
  argument_version: row.argument_version,
  service: row.service,
  action: row.service === "gmail" ? "set_starred" : "set_busy",
  status: row.status,
  arguments: argsFor(row),
  previous_value: snapshotFor(row).value,
  readback: snapshotFor(row).readback ?? null,
  reason: row.reason,
  provider_acknowledged: row.provider_acknowledged === 1,
  automation_inbox_id: row.inbox_id,
  created_at: row.created_at,
  updated_at: row.updated_at
});

export class ServiceWriteOperations {
  private readonly db;
  private readonly inbox;
  private readonly workflows;
  private readonly work;
  constructor(private readonly accounts: ServiceAccounts) {
    this.db = accounts.store.db;
    this.inbox = new AutomationStore(this.db);
    this.workflows = new WorkflowStore(this.db);
    this.work = new ManagerWorkStore(this.db);
  }

  private find(scope: Scope, field: "id" | "request_id", value: string) {
    return this.db
      .prepare(
        `SELECT * FROM kosmora_service_write_operations
        WHERE owner_id=? AND project_id=? AND service=? AND ${field}=?`
      )
      .get(scope.ownerId, scope.projectId, scope.service, value) as Row | undefined;
  }

  private get(scope: Scope, id: string) {
    const row = this.find(scope, "id", id);
    if (!row) throw Error("SERVICE_OPERATION_NOT_FOUND");
    return row;
  }

  private checkBindings(scope: Scope, args: WriteArguments) {
    if (args.work_result) {
      const current = this.work.get(args.work_result.id, scope.ownerId);
      if (current?.project_id !== scope.projectId) throw Error("SERVICE_WORK_RESULT_NOT_FOUND");
      if (
        current.version !== args.work_result.version ||
        current.status !== "completed" ||
        current.stage !== "done" ||
        !current.draft
      )
        throw Error("SERVICE_WORK_RESULT_CHANGED");
    }
    if (args.workflow) {
      const current = this.workflows.get(scope.projectId, scope.ownerId, args.workflow.id);
      if (current?.version !== args.workflow.version || current.archived_at)
        throw Error("SERVICE_WORKFLOW_CHANGED");
    }
  }

  private context(scope: Scope, row: Row): GrantContext {
    const context = this.accounts.writeContext(scope);
    if (context.connectionId !== row.connection_id || context.epoch !== row.owner_epoch)
      throw Error("SERVICE_CONNECTION_CHANGED");
    return context;
  }

  private async readTarget(scope: Scope, row: Row, targetId: string) {
    const context = this.context(scope, row);
    const adapter = googleWriteAdapter(this.accounts, context, targetId);
    const snapshot = await adapter.read();
    this.accounts.assertWriteContext(context);
    return { adapter, context, snapshot };
  }

  list(scope: Scope, workId?: string) {
    return (
      this.db
        .prepare(
          `SELECT * FROM kosmora_service_write_operations
          WHERE owner_id=? AND project_id=? AND service=?
            AND (? IS NULL OR json_extract(arguments_json, '$.work_result.id')=?)
          ORDER BY updated_at DESC,id LIMIT 100`
        )
        .all(scope.ownerId, scope.projectId, scope.service, workId ?? null, workId ?? null) as Row[]
    ).map(view);
  }

  receipt(scope: Scope, id: string) {
    return view(this.get(scope, id));
  }

  async preview(scope: Scope, requestId: string, args: WriteArguments) {
    const context = this.accounts.writeContext(scope);
    const previous = this.find(scope, "request_id", requestId);
    if (previous && previous.connection_id !== context.connectionId)
      throw Error("SERVICE_CONNECTION_CHANGED");
    const sameArguments =
      previous && integrationArgumentHash(argsFor(previous)) === integrationArgumentHash(args);
    if (previous && previous.status !== "preview") {
      if (!sameArguments) throw Error("SERVICE_PREVIEW_STALE");
      return view(previous);
    }
    this.checkBindings(scope, args);
    const snapshot = await googleWriteAdapter(this.accounts, context, args.target_id).read();
    this.accounts.assertWriteContext(context);
    return automationTransaction(this.db, () => {
      this.checkBindings(scope, args);
      const current = this.find(scope, "request_id", requestId);
      if (
        current?.argument_version !== previous?.argument_version ||
        current?.status !== previous?.status ||
        current?.reason !== previous?.reason
      )
        throw Error("SERVICE_PREVIEW_STALE");
      if (
        sameArguments &&
        previous.reason === null &&
        previewIsCurrent(previous) &&
        snapshotFor(previous).revision === snapshot.revision &&
        snapshotFor(previous).value === snapshot.value
      )
        return view(previous);
      const now = new Date().toISOString();
      const id = previous?.id ?? randomUUID();
      if (previous)
        this.db
          .prepare(
            `UPDATE kosmora_service_write_operations
          SET argument_version=argument_version+1, arguments_json=?, snapshot_json=?, reason=NULL, updated_at=? WHERE id=?`
          )
          .run(JSON.stringify(args), JSON.stringify(snapshot), now, id);
      else
        this.db
          .prepare(
            `INSERT INTO kosmora_service_write_operations
          (id, owner_id, project_id, service, request_id, connection_id, owner_epoch,
           argument_version, arguments_json, snapshot_json, status, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,1,?,?,'preview',?,?)`
          )
          .run(
            id,
            scope.ownerId,
            scope.projectId,
            scope.service,
            requestId,
            context.connectionId,
            context.epoch,
            JSON.stringify(args),
            JSON.stringify(snapshot),
            now,
            now
          );
      return this.receipt(scope, id);
    });
  }

  private transition(
    row: Row,
    status: Status,
    reason: string | null,
    inboxId: string | null = null
  ) {
    return this.db
      .prepare(
        `UPDATE kosmora_service_write_operations
      SET status=?,reason=?,inbox_id=?,updated_at=? WHERE id=? AND status=? AND argument_version=? AND reason IS ?`
      )
      .run(
        status,
        reason,
        inboxId,
        new Date().toISOString(),
        row.id,
        row.status,
        row.argument_version,
        row.reason
      ).changes;
  }

  cancel(scope: Scope, id: string, version: number) {
    const row = this.get(scope, id);
    if (row.argument_version !== version) throw Error("SERVICE_PREVIEW_STALE");
    if (row.status === "cancelled") return view(row);
    if (row.status !== "preview" || !this.transition(row, "cancelled", null))
      throw Error("SERVICE_CANNOT_CANCEL");
    return this.receipt(scope, id);
  }

  private finish(
    scope: Scope,
    row: Row,
    status: "completed" | "observed",
    changed: boolean,
    observed: WriteSnapshot
  ) {
    return automationTransaction(this.db, () => {
      const current = this.get(scope, row.id);
      if (
        current.status !== row.status ||
        current.reason !== row.reason ||
        current.argument_version !== row.argument_version
      )
        return view(current);
      const args = argsFor(row);
      const inboxId =
        args.workflow && status === "completed" && changed
          ? this.inbox.recordEventReceipt({
              owner: scope.ownerId,
              project: scope.projectId,
              receiptId: row.id,
              source: scope.service,
              eventType:
                scope.service === "gmail" ? "mail.starred.changed" : "calendar.event.busy.changed",
              eventId: row.id,
              workflowId: args.workflow.id,
              definitionVersion: args.workflow.version,
              body: {
                operation_id: row.id,
                target_id: args.target_id,
                value: args.value,
                ...(args.work_result ? { work_result: args.work_result } : {})
              }
            }).receipt.id
          : null;
      this.transition(
        row,
        status,
        status === "observed" ? "SERVICE_EFFECT_OBSERVED" : null,
        inboxId
      );
      const readback = { ...observed, observed_at: new Date().toISOString() };
      this.db
        .prepare("UPDATE kosmora_service_write_operations SET snapshot_json=? WHERE id=?")
        .run(JSON.stringify({ ...snapshotFor(row), readback }), row.id);
      return this.receipt(scope, row.id);
    });
  }

  async confirm(scope: Scope, id: string, version: number) {
    const row = this.get(scope, id);
    if (row.argument_version !== version) throw Error("SERVICE_PREVIEW_STALE");
    if (row.status !== "preview") return view(row);
    if (row.reason === "SERVICE_PREVIEW_STALE") throw Error("SERVICE_PREVIEW_STALE");
    if (!previewIsCurrent(row)) {
      this.transition(row, "preview", "SERVICE_PREVIEW_STALE");
      throw Error("SERVICE_PREVIEW_STALE");
    }
    const args = argsFor(row);
    this.checkBindings(scope, args);
    const reviewed = snapshotFor(row);
    const { adapter, context, snapshot } = await this.readTarget(scope, row, args.target_id).catch(
      (error: unknown) => {
        const reason = authorizationFailure(error);
        if (reason) this.transition(row, "rejected", reason);
        throw error;
      }
    );
    this.checkBindings(scope, args);
    if (
      !previewIsCurrent(row) ||
      snapshot.revision !== reviewed.revision ||
      snapshot.value !== reviewed.value
    ) {
      this.transition(row, "preview", "SERVICE_PREVIEW_STALE");
      throw Error("SERVICE_PREVIEW_STALE");
    }
    if (!this.transition(row, "running", null)) {
      const current = this.get(scope, id);
      if (current.argument_version !== version) throw Error("SERVICE_PREVIEW_STALE");
      return view(current);
    }
    const running = { ...row, status: "running" as const };
    if (snapshot.value === args.value)
      return this.finish(scope, running, "completed", false, snapshot);
    let dispatched = false;
    let uncertainReason = "SERVICE_WRITE_UNCERTAIN";
    try {
      await adapter.apply(args.value, snapshot, () => {
        this.checkBindings(scope, args);
        if (!previewIsCurrent(row)) throw Error("SERVICE_PREVIEW_STALE");
        dispatched = true;
      });
      this.db
        .prepare(
          `UPDATE kosmora_service_write_operations SET provider_acknowledged=1
        WHERE id=? AND status='running' AND argument_version=?`
        )
        .run(id, version);
      const observed = await adapter.read();
      this.accounts.assertWriteContext(context);
      if (observed.value === args.value)
        return this.finish(scope, running, "completed", true, observed);
    } catch (error) {
      if (error instanceof Error && error.message === "SERVICE_PREVIEW_STALE") {
        this.transition(running, "preview", error.message);
        throw error;
      }
      const authReason = authorizationFailure(error);
      if (authReason && dispatched) uncertainReason = authReason;
      if (
        error instanceof Error &&
        ((authReason && !dispatched) ||
          [
            "SERVICE_PROVIDER_REFUSED",
            "SERVICE_WORK_RESULT_CHANGED",
            "SERVICE_WORK_RESULT_NOT_FOUND",
            "SERVICE_WORKFLOW_CHANGED"
          ].includes(error.message))
      ) {
        this.transition(running, "rejected", error.message);
        return this.receipt(scope, id);
      }
    }
    this.transition(running, "uncertain", uncertainReason);
    return this.receipt(scope, id);
  }

  async reconcile(scope: Scope, id: string, version: number) {
    let row = this.get(scope, id);
    if (row.argument_version !== version) throw Error("SERVICE_PREVIEW_STALE");
    if (row.status === "running") {
      if (Date.now() - Date.parse(row.updated_at) < dispatchGraceMs) return view(row);
      // A process may have stopped after claiming the dispatch. Persist uncertainty
      // before readback, including when authorization or the provider is unavailable.
      if (!this.transition(row, "uncertain", "SERVICE_WRITE_UNCERTAIN"))
        return this.receipt(scope, id);
      row = this.get(scope, id);
    }
    if (row.status !== "uncertain") return view(row);
    const args = argsFor(row);
    let observed: WriteSnapshot;
    try {
      ({ snapshot: observed } = await this.readTarget(scope, row, args.target_id));
    } catch (error) {
      const reason = authorizationFailure(error);
      if (reason) {
        if (reason !== row.reason) this.transition(row, "uncertain", reason);
        return this.receipt(scope, id);
      }
      if (
        error instanceof TypeError ||
        error instanceof SyntaxError ||
        (error instanceof Error &&
          ["SERVICE_TARGET_NOT_ALLOWED", "SERVICE_TARGET_UNAVAILABLE"].includes(error.message))
      )
        return this.receipt(scope, id);
      throw error;
    }
    if (observed.value === args.value && snapshotFor(row).value !== args.value)
      return this.finish(
        scope,
        row,
        row.provider_acknowledged === 1 ? "completed" : "observed",
        true,
        observed
      );
    return this.receipt(scope, id);
  }
}
