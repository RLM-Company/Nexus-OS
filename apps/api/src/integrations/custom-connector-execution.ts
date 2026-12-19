import { createHash } from "node:crypto";
import type { PolicyStore } from "@cosmora/db";
import { GuardedToolRuntime } from "@cosmora/tool-runtime";
import { canonicalIntegrationArguments } from "../integration-request-key.js";
import type { CustomScope } from "./custom-connector-store.js";
import type { CustomConnectorGrantStore } from "./custom-connector-grant-store.js";
import { planCustomConnectorRequest } from "./custom-connector-request.js";
import { hasConnectorSocket } from "./custom-connector-isolation.js";
import { executeIsolatedHttpsRequest } from "./custom-connector-https.js";

type Call = {
  revision: number;
  generation: string;
  operation_id: string;
  request_id: string;
  arguments: unknown;
  reviewed_plan_sha256: string;
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export class CustomConnectorExecution {
  private readonly pending = new Map<
    string,
    Set<{
      controller: AbortController;
      done: Promise<unknown>;
      projectId: string;
      connectorId: string;
      generation: string;
    }>
  >();
  constructor(
    private readonly grants: CustomConnectorGrantStore,
    private readonly policy: PolicyStore,
    private readonly stopped: (scope: CustomScope) => boolean,
    private readonly transport = executeIsolatedHttpsRequest,
    private readonly refresh?: (
      scope: CustomScope,
      id: string,
      revision: number,
      generation: string,
      operation: string,
      guard: () => void
    ) => Promise<void>
  ) {}

  transportReady() {
    return this.transport !== executeIsolatedHttpsRequest || hasConnectorSocket();
  }

  private assertRunning(scope: CustomScope) {
    if (!this.transportReady()) throw Error("CUSTOM_EGRESS_UNAVAILABLE");
    if (this.stopped(scope)) throw Error("CUSTOM_EXECUTION_STOPPED");
  }

  plan(scope: CustomScope, id: string, call: Omit<Call, "request_id" | "reviewed_plan_sha256">) {
    this.assertRunning(scope);
    const { saved } = this.grants.assertActive(
      scope,
      id,
      call.revision,
      call.generation,
      call.operation_id
    );
    const plan = planCustomConnectorRequest(
      saved.draft,
      call.operation_id,
      canonicalIntegrationArguments(call.arguments)
    );
    return {
      plan,
      reviewed_plan_sha256: hash(
        JSON.stringify([scope.ownerId, scope.projectId, id, call.revision, call.generation, plan])
      ),
      network_dispatched: false,
      confirmation_required: true
    };
  }

  async invoke(scope: CustomScope, id: string, call: Call, assertContext: () => void = () => {}) {
    assertContext();
    const reviewed = this.plan(scope, id, call);
    if (reviewed.reviewed_plan_sha256 !== call.reviewed_plan_sha256)
      throw Error("CUSTOM_PLAN_CHANGED");
    const controller = new AbortController();
    const active = this.pending.get(scope.ownerId) ?? new Set();
    if (active.size >= 4) throw Error("CUSTOM_CONCURRENCY_LIMIT");
    this.pending.set(scope.ownerId, active);
    const guard = () => {
      controller.signal.throwIfAborted();
      this.assertRunning(scope);
      assertContext();
      this.grants.assertActive(scope, id, call.revision, call.generation, call.operation_id);
    };
    let transient: unknown;
    // The durable policy result is a content-free receipt; actual external
    // response data is returned only to this authorized, active invocation.
    const runtime = new GuardedToolRuntime(this.policy);
    runtime.register({
      id: "integration.custom-http.call",
      requiresConfirmation: true,
      bindInputToIntent: true,
      resolveCapabilities: () => [
        "integration.private.use",
        "external.communicate",
        "workspace.write"
      ],
      execute: async () => {
        guard();
        await this.refresh?.(scope, id, call.revision, call.generation, call.operation_id, guard);
        guard();
        const credential = this.grants.admit(
          scope,
          id,
          call.revision,
          call.generation,
          call.operation_id
        );
        const result = await this.transport({
          plan: reviewed.plan,
          approvedBaseUrl: this.grants.assertActive(
            scope,
            id,
            call.revision,
            call.generation,
            call.operation_id
          ).saved.draft.base_url,
          credential,
          assertActive: guard,
          signal: controller.signal
        });
        guard();
        transient = result.body;
        return {
          http_status: result.status,
          response_sha256: hash(JSON.stringify(result.body)),
          external_effect_verified: false
        };
      }
    });
    const job = runtime.invoke({
      toolId: "integration.custom-http.call",
      projectId: scope.projectId,
      actorId: scope.ownerId,
      objectIds: [scope.projectId, "custom:" + id, "grant:" + call.generation, call.operation_id],
      purpose:
        "Execute reviewed custom integration " +
        id +
        " " +
        reviewed.plan.method +
        " (" +
        call.operation_id +
        ")",
      idempotencyKey: "custom:" + id + ":" + call.request_id,
      input: {
        revision: call.revision,
        generation: call.generation,
        operation_id: call.operation_id,
        reviewed_plan_sha256: call.reviewed_plan_sha256
      }
    });
    const entry = {
      controller,
      done: job,
      projectId: scope.projectId,
      connectorId: id,
      generation: call.generation
    };
    active.add(entry);
    try {
      const outcome = await job;
      guard();
      const common = { status: outcome.status, operation_id: outcome.verdict.operation_id };
      if (outcome.status === "WAITING_CONFIRMATION")
        return { ...common, confirmation_id: outcome.confirmation.confirmation_id };
      if (outcome.status !== "EXECUTED") return common;
      return {
        ...common,
        receipt: outcome.result,
        replayed: outcome.replayed,
        ...(outcome.replayed
          ? { response_available: false }
          : { response_available: true, response: transient })
      };
    } finally {
      active.delete(entry);
      if (!active.size) this.pending.delete(scope.ownerId);
    }
  }

  async quiesce(owner: string) {
    const active = [...(this.pending.get(owner) ?? [])];
    for (const entry of active) entry.controller.abort();
    await Promise.allSettled(active.map((entry) => entry.done));
  }

  abort(scope: CustomScope, id: string, generation: string) {
    for (const entry of this.pending.get(scope.ownerId) ?? []) {
      if (
        entry.projectId === scope.projectId &&
        entry.connectorId === id &&
        entry.generation === generation
      )
        entry.controller.abort();
    }
  }
}
