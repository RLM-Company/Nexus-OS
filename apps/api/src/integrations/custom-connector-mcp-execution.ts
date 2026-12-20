import type { PolicyStore } from "@cosmora/db";
import { GuardedToolRuntime } from "@cosmora/tool-runtime";
import { configuredMcpDiscovery, type McpDiscovery } from "../mcp-discovery.js";
import { canonicalIntegrationArguments } from "../integration-request-key.js";
import {
  boundMcpCatalogDigest,
  validateBoundMcpCatalog,
  type BoundMcpCatalog
} from "../mcp-bound-catalog.js";
import type { CustomScope } from "./custom-connector-store.js";
import { mcpHash, type CustomMcpStore, type McpVersion } from "./custom-connector-mcp-store.js";

type Plan = McpVersion & {
  action: "discover" | "call";
  tool?: string;
  arguments?: unknown;
};
type Call = Plan & { request_id: string; reviewed_plan_sha256: string };
type Factory = (env: NodeJS.ProcessEnv) => McpDiscovery | undefined;
type Pending = {
  scope: CustomScope;
  id: string;
  generation: string;
  cancelled: boolean;
  done: Promise<unknown>;
};

export class CustomMcpExecution {
  private readonly pending = new Set<Pending>();
  constructor(
    private readonly store: CustomMcpStore,
    private readonly policy: PolicyStore,
    private readonly stopped: (scope: CustomScope) => boolean,
    private readonly factory: Factory = configuredMcpDiscovery
  ) {}

  private assertRunning(scope: CustomScope) {
    if (this.stopped(scope)) throw Error("CUSTOM_MCP_STOPPED");
  }

  preview(scope: CustomScope, id: string, input: Plan) {
    this.assertRunning(scope);
    const connection = this.store.active(scope, id, input);
    let args: Record<string, unknown> | undefined;
    if (input.action === "discover") {
      if (input.tool !== undefined || input.arguments !== undefined)
        throw Error("CUSTOM_MCP_ARGUMENTS_INVALID");
    } else if (input.action === "call") {
      if (!input.tool || !connection.approved_tools.includes(input.tool))
        throw Error("CUSTOM_MCP_TOOL_NOT_APPROVED");
      if (!input.arguments || typeof input.arguments !== "object" || Array.isArray(input.arguments))
        throw Error("CUSTOM_MCP_ARGUMENTS_INVALID");
      args = canonicalIntegrationArguments(input.arguments) as Record<string, unknown>;
      if (Buffer.byteLength(JSON.stringify(args)) > 16_384)
        throw Error("CUSTOM_MCP_ARGUMENTS_INVALID");
    } else throw Error("CUSTOM_MCP_ARGUMENTS_INVALID");
    const plan = {
      endpoint: connection.endpoint,
      action: input.action,
      catalog_digest: connection.catalog_bound_digest,
      ...(input.tool === undefined ? {} : { tool: input.tool }),
      ...(args === undefined ? {} : { arguments: args })
    };
    return {
      plan,
      reviewed_plan_sha256: mcpHash([
        scope.ownerId,
        scope.projectId,
        id,
        input.generation,
        input.revision,
        plan
      ]),
      confirmation_required: true,
      network_dispatched: false
    };
  }

  async invoke(scope: CustomScope, id: string, input: Call, assertContext: () => void = () => {}) {
    assertContext();
    const reviewed = this.preview(scope, id, input);
    if (reviewed.reviewed_plan_sha256 !== input.reviewed_plan_sha256)
      throw Error("CUSTOM_MCP_PLAN_CHANGED");
    if ([...this.pending].filter((entry) => entry.scope.ownerId === scope.ownerId).length >= 4)
      throw Error("CUSTOM_MCP_CONCURRENCY_LIMIT");
    let cancelled = false;
    const guard = () => {
      if (cancelled) throw Error("CUSTOM_MCP_CHANGED");
      assertContext();
      this.assertRunning(scope);
      this.store.active(scope, id, input);
    };
    let observed: BoundMcpCatalog | undefined;
    let transient: unknown;
    const runtime = new GuardedToolRuntime(this.policy);
    runtime.register({
      id: "integration.custom-mcp.invoke",
      requiresConfirmation: true,
      bindInputToIntent: true,
      resolveCapabilities: () => [
        "integration.private.use",
        "external.communicate",
        "workspace.write"
      ],
      execute: async () => {
        guard();
        const { value, bearer } = this.store.admit(scope, id, input);
        const pilot = this.factory({
          KOSMORA_MCP_URL: value.endpoint,
          KOSMORA_MCP_PROJECT: scope.projectId,
          KOSMORA_MCP_OWNER: scope.ownerId,
          KOSMORA_MCP_BEARER: bearer,
          KOSMORA_MCP_REVISION: value.generation + "." + String(value.revision),
          KOSMORA_MCP_TOOLS_JSON: JSON.stringify(
            value.approved_tools.map((name) => ({ name, kind: "write" }))
          )
        });
        if (!pilot) throw Error("CUSTOM_MCP_UNAVAILABLE");
        if (input.action === "discover") {
          if (!pilot.discoverBound) throw Error("CUSTOM_MCP_SCHEMA_INVALID");
          observed = validateBoundMcpCatalog(await pilot.discoverBound(guard));
          guard();
          if (bearer && JSON.stringify(observed).includes(bearer))
            throw Error("CUSTOM_MCP_CATALOG_INVALID");
          return {
            catalog_sha256: boundMcpCatalogDigest(observed),
            tool_count: observed.tools.length
          };
        }
        const tool = pilot.approvedTools?.find((item) => item.name === input.tool);
        if (
          !tool ||
          !pilot.callBoundTool ||
          !reviewed.plan.arguments ||
          !value.catalog_bound_digest
        )
          throw Error("CUSTOM_MCP_TOOL_NOT_APPROVED");
        guard();
        const result = await pilot.callBoundTool(
          tool.id,
          reviewed.plan.arguments,
          value.catalog_bound_digest,
          guard
        );
        guard();
        if (bearer && JSON.stringify(result).includes(bearer))
          throw Error("CUSTOM_MCP_RESULT_UNVERIFIED");
        transient = result;
        return { response_sha256: mcpHash(result), external_effect_verified: false };
      }
    });
    const job = runtime.invoke({
      toolId: "integration.custom-mcp.invoke",
      projectId: scope.projectId,
      actorId: scope.ownerId,
      objectIds: [
        scope.projectId,
        "custom-mcp:" + id,
        "generation:" + input.generation,
        "revision:" + String(input.revision),
        input.action,
        ...(input.tool ? [input.tool] : [])
      ],
      purpose: "Execute reviewed MCP " + input.action + " for " + id,
      idempotencyKey: "custom-mcp:" + id + ":" + input.request_id,
      input: {
        generation: input.generation,
        revision: input.revision,
        reviewed_plan_sha256: input.reviewed_plan_sha256
      }
    });
    const entry: Pending = {
      scope,
      id,
      generation: input.generation,
      done: job,
      get cancelled() {
        return cancelled;
      },
      set cancelled(value: boolean) {
        cancelled = value;
      }
    };
    this.pending.add(entry);
    try {
      const outcome = await job;
      guard();
      const common = { status: outcome.status, operation_id: outcome.verdict.operation_id };
      if (outcome.status === "WAITING_CONFIRMATION")
        return { ...common, confirmation_id: outcome.confirmation.confirmation_id };
      if (outcome.status !== "EXECUTED") return common;
      if (input.action === "discover" && !outcome.replayed) {
        if (!observed) throw Error("CUSTOM_MCP_RESULT_UNVERIFIED");
        const connection = this.store.observe(scope, id, input, observed);
        return {
          ...common,
          replayed: false,
          receipt: outcome.result,
          connection,
          response_available: false
        };
      }
      return {
        ...common,
        replayed: outcome.replayed,
        receipt: outcome.result,
        ...(outcome.replayed
          ? { response_available: false }
          : { response_available: true, response: transient })
      };
    } finally {
      this.pending.delete(entry);
    }
  }

  revoke(scope: CustomScope, id: string, generation: string) {
    const result = this.store.revoke(scope, id, generation);
    for (const entry of this.pending)
      if (
        entry.scope.ownerId === scope.ownerId &&
        entry.scope.projectId === scope.projectId &&
        entry.id === id &&
        entry.generation === generation
      )
        entry.cancelled = true;
    return result;
  }

  async quiesce(owner: string) {
    const active = [...this.pending].filter((entry) => entry.scope.ownerId === owner);
    for (const entry of active) entry.cancelled = true;
    await Promise.allSettled(active.map((entry) => entry.done));
  }
}
