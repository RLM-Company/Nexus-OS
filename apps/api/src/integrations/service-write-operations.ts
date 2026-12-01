import { randomUUID } from "node:crypto";
import { AutomationStore, automationTransaction, WorkflowStore } from "@cosmora/db";
import type { ServiceAccounts } from "./oauth-runtime.js";
import type { GrantContext, Scope } from "./oauth-store.js";
import { googleWriteAdapter, type WriteSnapshot } from "./google-write-adapter.js";
import { integrationArgumentHash } from "../integration-request-key.js";

export type WriteArguments = {
  target_id: string;
  value: boolean;
  workflow?: { id: string; version: number };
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
const argsFor = (row: Row) => JSON.parse(row.arguments_json) as WriteArguments;
const snapshotFor = (row: Row) => JSON.parse(row.snapshot_json) as WriteSnapshot;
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
  constructor(private readonly accounts: ServiceAccounts) {
    this.db = accounts.store.db;
    this.inbox = new AutomationStore(this.db);
    this.workflows = new WorkflowStore(this.db);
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

  private checkWorkflow(scope: Scope, args: WriteArguments) {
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

  list(scope: Scope) {
    return (
      this.db
        .prepare(
          `SELECT * FROM kosmora_service_write_operations
          WHERE owner_id=? AND project_id=? AND service=? ORDER BY updated_at DESC,id LIMIT 100`
        )
        .all(scope.ownerId, scope.projectId, scope.service) as Row[]
    ).map(view);
  }

  receipt(scope: Scope, id: string) {
    return view(this.get(scope, id));
  }

  async preview(scope: Scope, requestId: string, args: WriteArguments) {
    const context = this.accounts.writeContext(scope);
    this.checkWorkflow(scope, args);
    const previous = this.find(scope, "request_id", requestId);
    if (previous && previous.connection_id !== context.connectionId)
      throw Error("SERVICE_CONNECTION_CHANGED");
    const sameArguments =
      previous && integrationArgumentHash(argsFor(previous)) === integrationArgumentHash(args);
    if (previous && previous.status !== "preview") {
      if (!sameArguments) throw Error("SERVICE_PREVIEW_STALE");
      return view(previous);
    }
    const snapshot = await googleWriteAdapter(this.accounts, context, args.target_id).read();
    this.accounts.assertWriteContext(context);
    return automationTransaction(this.db, () => {
      const current = this.find(scope, "request_id", requestId);
      if (
        current?.argument_version !== previous?.argument_version ||
        current?.status !== previous?.status
      )
        throw Error("SERVICE_PREVIEW_STALE");
      if (
        sameArguments &&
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
          SET argument_version=argument_version+1, arguments_json=?, snapshot_json=?, updated_at=? WHERE id=?`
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
      SET status=?,reason=?,inbox_id=?,updated_at=? WHERE id=? AND status=? AND argument_version=?`
      )
      .run(
        status,
        reason,
        inboxId,
        new Date().toISOString(),
        row.id,
        row.status,
        row.argument_version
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

  private finish(scope: Scope, row: Row, status: "completed" | "observed", changed: boolean) {
    return automationTransaction(this.db, () => {
      const current = this.get(scope, row.id);
      if (current.status !== row.status) return view(current);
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
              body: { operation_id: row.id, target_id: args.target_id, value: args.value }
            }).receipt.id
          : null;
      this.transition(
        row,
        status,
        status === "observed" ? "SERVICE_EFFECT_OBSERVED" : null,
        inboxId
      );
      return this.receipt(scope, row.id);
    });
  }

  async confirm(scope: Scope, id: string, version: number) {
    const row = this.get(scope, id);
    if (row.argument_version !== version) throw Error("SERVICE_PREVIEW_STALE");
    if (row.status !== "preview") return view(row);
    if (!previewIsCurrent(row)) throw Error("SERVICE_PREVIEW_STALE");
    const context = this.context(scope, row);
    const args = argsFor(row);
    const reviewed = snapshotFor(row);
    const adapter = googleWriteAdapter(this.accounts, context, args.target_id);
    const snapshot = await adapter.read();
    this.accounts.assertWriteContext(context);
    this.checkWorkflow(scope, args);
    if (
      !previewIsCurrent(row) ||
      snapshot.revision !== reviewed.revision ||
      snapshot.value !== reviewed.value
    )
      throw Error("SERVICE_PREVIEW_STALE");
    if (!this.transition(row, "running", null)) {
      const current = this.get(scope, id);
      if (current.argument_version !== version) throw Error("SERVICE_PREVIEW_STALE");
      return view(current);
    }
    const running = { ...row, status: "running" as const };
    if (snapshot.value === args.value) return this.finish(scope, running, "completed", false);
    try {
      await adapter.apply(args.value, snapshot);
      this.db
        .prepare(
          `UPDATE kosmora_service_write_operations SET provider_acknowledged=1
        WHERE id=? AND status='running' AND argument_version=?`
        )
        .run(id, version);
      const observed = await adapter.read();
      this.accounts.assertWriteContext(context);
      if (observed.value === args.value) return this.finish(scope, running, "completed", true);
    } catch (error) {
      if (
        error instanceof Error &&
        ["SERVICE_PROVIDER_REFUSED", "SERVICE_PREVIEW_STALE"].includes(error.message)
      ) {
        this.transition(running, "rejected", error.message);
        return this.receipt(scope, id);
      }
    }
    this.transition(running, "uncertain", "SERVICE_WRITE_UNCERTAIN");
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
    const context = this.context(scope, row);
    const args = argsFor(row);
    const observed = await googleWriteAdapter(this.accounts, context, args.target_id).read();
    this.accounts.assertWriteContext(context);
    if (observed.value === args.value && snapshotFor(row).value !== args.value)
      return this.finish(
        scope,
        row,
        row.provider_acknowledged === 1 ? "completed" : "observed",
        true
      );
    return this.receipt(scope, id);
  }
}
