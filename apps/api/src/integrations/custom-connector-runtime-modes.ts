import { createHash } from "node:crypto";
import { integrationArgumentHash } from "../integration-request-key.js";
import type { ManagerWork } from "@cosmora/contracts";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectServiceTool } from "./chat-tools.js";
import type { CustomMode } from "./custom-connector-mode-store.js";

export type RuntimeModeTarget = { mode: CustomMode; subject: string };

/** A graph-bound task never inherits standalone Work authority when its
 * origin cannot be resolved. Stars assignments are scoped to one child work
 * ID (including reassignment/retry), and automations to a trigger, immutable
 * definition version and node. No subject is taken from model output. */
export function workIntegrationTarget(
  db: DatabaseSync,
  work: ManagerWork,
  graph: {
    id: string;
    project_id: string;
    owner_id: string;
    client_request_id: string;
    mode: string;
    archived_at?: string;
    organization_stage?: unknown;
    workflow_context?: unknown;
  } | null
): RuntimeModeTarget | null {
  const binding = work.dag_binding;
  if (!binding) return { mode: "work", subject: work.id };
  if (
    !binding.bound ||
    !graph ||
    graph.id !== binding.graph_id ||
    graph.project_id !== work.project_id ||
    graph.owner_id !== work.owner_id ||
    graph.mode !== "active" ||
    graph.archived_at
  )
    return null;
  if (
    binding.organization_dispatch ||
    binding.task_only ||
    graph.organization_stage ||
    /^stars:[a-f0-9]{64}$/u.test(graph.client_request_id) ||
    graph.client_request_id.startsWith("stars-delegation:") ||
    graph.client_request_id.startsWith("org-stage:")
  ) {
    return { mode: "stars", subject: work.id };
  }
  if (graph.client_request_id.startsWith("automation:") || graph.workflow_context) {
    const row = db
      .prepare(
        "SELECT r.trigger_id,r.definition_version FROM automation_runs r JOIN automation_triggers t ON t.id=r.trigger_id AND t.owner_id=r.owner_id AND t.project_id=r.project_id WHERE r.dag_id=? AND r.owner_id=? AND r.project_id=? AND r.status='running' AND t.status='enabled'"
      )
      .get(graph.id, work.owner_id, work.project_id) as
      { trigger_id: string; definition_version: number } | undefined;
    return row
      ? {
          mode: "automation",
          subject: row.trigger_id + ":" + String(row.definition_version) + ":" + binding.node_id
        }
      : null;
  }
  return { mode: "work", subject: work.id };
}

export function proposalRequestId(parts: readonly string[]) {
  const hex = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return (
    hex.slice(0, 8) +
    "-" +
    hex.slice(8, 12) +
    "-4" +
    hex.slice(13, 16) +
    "-8" +
    hex.slice(17, 20) +
    "-" +
    hex.slice(20, 32)
  );
}

export function workProposalInstruction(tools: readonly ProjectServiceTool[]) {
  if (!tools.length) return "";
  return (
    "\nThe owner has allowed only local integration proposals. Optionally add an integration_proposals array alongside files in the draft JSON. Each item must be {name,arguments}, where name is one of the following tools and arguments matches its parameters. At most four. These are proposals, not remote reads or writes; never claim an external result. Continue to return all required files. Available proposal tools: " +
    JSON.stringify(tools.map((tool) => tool.definition.function))
  );
}

export function splitWorkProposals(value: unknown, tools: readonly ProjectServiceTool[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.hasOwn(value, "integration_proposals")
  )
    return {
      draft: value,
      calls: [] as { tool: ProjectServiceTool; args: Record<string, unknown> }[]
    };
  if (!tools.length) throw Error("CUSTOM_MODE_CHANGED");
  const { integration_proposals: raw, ...draft } = value as Record<string, unknown>;
  if (!Array.isArray(raw) || raw.length > 4) throw Error("CUSTOM_MODE_ARGUMENTS_LIMIT");
  const calls = (raw as unknown[]).map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw Error("CUSTOM_MODE_ARGUMENTS_LIMIT");
    const item = entry as Record<string, unknown>;
    const tool = tools.find((candidate) => candidate.definition.function.name === item.name);
    if (
      !tool ||
      Object.keys(item).length !== 2 ||
      !item.arguments ||
      typeof item.arguments !== "object" ||
      Array.isArray(item.arguments) ||
      Buffer.byteLength(JSON.stringify(item.arguments)) > 16_384
    )
      throw Error("CUSTOM_MODE_ARGUMENTS_LIMIT");
    return { tool, args: item.arguments as Record<string, unknown> };
  });
  // A second proposal for the same target would have its own approval ID.
  // Do not allow the model to split a comparison into two executable actions.
  const targets = new Map<string, boolean>();
  for (const { tool, args } of calls) {
    const key = integrationArgumentHash([
      tool.definition.function.name,
      args.path ?? {},
      args.query ?? {}
    ]);
    const comparison = Object.hasOwn(args, "alternative_body");
    if (targets.has(key) && (comparison || targets.get(key)))
      throw Error("CUSTOM_VARIANT_CONFLICT");
    targets.set(key, comparison);
  }
  return { draft, calls };
}
