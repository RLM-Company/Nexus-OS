import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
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
type Choice = "primary" | "alternative" | "single";
type Selection = { variant: Choice; binding: string; verifyBody?: string };
const requestKey = (id: string, request: string) => "custom:" + id + ":" + request;
const selectionTag = (choice: Selection) => "proposal:" + choice.binding + ":" + choice.variant;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// An echo can reveal a contradiction, but cannot prove a durable remote change.
// Only report field names to the current session. Never store service content.
export function compareReturnedFields(body: string, status: number, response: unknown) {
  if (
    status === 202 ||
    status === 204 ||
    status < 200 ||
    status >= 300 ||
    !response ||
    typeof response !== "object" ||
    Array.isArray(response)
  )
    return { state: "unavailable" as const };
  const expected = JSON.parse(body) as Record<string, unknown>;
  const actual = response as Record<string, unknown>;
  const fields = Object.keys(expected);
  const missing = fields.filter((key) => !Object.hasOwn(actual, key));
  const different = fields.filter(
    (key) => Object.hasOwn(actual, key) && !isDeepStrictEqual(expected[key], actual[key])
  );
  const state = different.length
    ? "different"
    : missing.length === fields.length
      ? "unavailable"
      : missing.length
        ? "partial"
        : "matching";
  return { state, missing, different };
}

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

  // Recover only the owner's decision, never the challenge or the response.
  decision(scope: CustomScope, id: string, requestId: string, binding: string, grant?: string) {
    const saved = this.policy.getOperation(scope.projectId, requestKey(id, requestId));
    if (!saved) return null;
    const variant = (["primary", "alternative", "single"] as const).find((candidate) =>
      saved.intent.object_ids.includes(selectionTag({ binding, variant: candidate }))
    );
    if (grant && !saved.intent.object_ids.includes("grant:" + grant))
      throw Error("CUSTOM_GRANT_CHANGED");
    if (!variant && !saved.intent.object_ids.some((value) => value.startsWith("proposal:")))
      return null;
    if (!variant || saved.actor_id !== scope.ownerId || saved.project_id !== scope.projectId)
      throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
    const status = saved.status;
    if (status === "WAITING_CONFIRMATION" && saved.confirmation_id) {
      const approval = this.policy.getConfirmation(saved.confirmation_id);
      if (approval?.status === "PENDING" && Date.parse(approval.expires_at) > Date.now())
        return { variant, status, confirmation_id: saved.confirmation_id };
      return { variant, status: "PAUSED" as const };
    }
    return { variant, status };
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

  async invoke(
    scope: CustomScope,
    id: string,
    call: Call,
    assertContext: () => void = () => {},
    requestedSelection?: Selection
  ) {
    assertContext();
    const reviewed = this.plan(scope, id, call);
    if (reviewed.reviewed_plan_sha256 !== call.reviewed_plan_sha256)
      throw Error("CUSTOM_PLAN_CHANGED");
    const verify = requestedSelection?.verifyBody;
    if (verify && (reviewed.plan.method !== "GET" || reviewed.plan.body))
      throw Error("CUSTOM_READBACK_UNAVAILABLE");
    const key = requestKey(id, call.request_id) + (verify ? ":readback" : "");
    // Preserve legacy single-action approvals issued before proposal tagging.
    const previous =
      requestedSelection?.variant === "single" && !verify
        ? this.policy.getOperation(scope.projectId, key)
        : null;
    const selection =
      previous && !previous.intent.object_ids.some((item) => item.startsWith("proposal:"))
        ? undefined
        : requestedSelection;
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
    let comparison: ReturnType<typeof compareReturnedFields> | undefined;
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
        if (verify) {
          const checked = compareReturnedFields(verify, result.status, result.body);
          comparison = checked;
          return {
            http_status: result.status,
            external_effect_verified: false,
            readback: {
              state: checked.state,
              missing: "missing" in checked ? (checked.missing?.length ?? 0) : 0,
              different: "different" in checked ? (checked.different?.length ?? 0) : 0
            }
          };
        }
        transient = result.body;
        if (reviewed.plan.body && ["POST", "PATCH", "PUT"].includes(reviewed.plan.method))
          comparison = compareReturnedFields(reviewed.plan.body, result.status, result.body);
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
      objectIds: [
        scope.projectId,
        "custom:" + id,
        "grant:" + call.generation,
        call.operation_id,
        ...(selection ? [selectionTag(selection)] : [])
      ],
      purpose:
        (verify
          ? "Сверить сохранённые поля, только чтение · "
          : "Execute reviewed custom integration ") +
        id +
        " " +
        reviewed.plan.method +
        " (" +
        call.operation_id +
        ")" +
        (selection
          ? (selection.variant === "single"
              ? ""
              : " · Вариант " + (selection.variant === "primary" ? "А" : "Б")) +
            " · " +
            call.request_id
          : ""),
      idempotencyKey: key,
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
      if (verify)
        return {
          ...common,
          receipt: outcome.result,
          replayed: outcome.replayed,
          ...(comparison ? { response_comparison: comparison } : {})
        };
      return {
        ...common,
        receipt: outcome.result,
        replayed: outcome.replayed,
        ...(outcome.replayed
          ? { response_available: false }
          : {
              response_available: true,
              response: transient,
              ...(comparison ? { response_comparison: comparison } : {})
            })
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
