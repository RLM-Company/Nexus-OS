import type { StarsToolGuard } from "./custom-connector-stars-guard.js";
import type { ManagerWork } from "@cosmora/contracts";
import { orderConnectorTools } from "@cosmora/core/connector-ranking";
import { proposalRequestId, workIntegrationTarget } from "./custom-connector-runtime-modes.js";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CustomScope, CustomConnectorStore } from "./custom-connector-store.js";
import {
  canonicalIntegrationArguments,
  integrationArgumentHash
} from "../integration-request-key.js";
import { planCustomConnectorRequest } from "./custom-connector-request.js";
import { connectorObjectSchema } from "./custom-connector-draft.js";
import { githubCreationRead } from "./custom-connector-github-issue.js";
import { gitlabCreationRead } from "./custom-connector-gitlab-issue.js";
import { createdRecordRead } from "./custom-connector-created-record.js";
import type { ProjectServiceTool } from "./chat-tools.js";

export type CustomMode = "chat" | "project_chat" | "work" | "koscode" | "stars" | "automation";
type ModeGrant = {
  connector_id: string;
  mode: CustomMode;
  subject_id: string;
  revision: number;
  generation: string;
  operation_ids_json: string;
  expires_at: number;
};
type Proposal = {
  proposal_id: string;
  operation_id: string;
  arguments_json: string;
  plan_sha256: string;
  created_at: number;
};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const validateMode = (mode: CustomMode, subject: string) => {
  if (mode === "chat" || mode === "project_chat") {
    if (subject !== "") throw Error("CUSTOM_MODE_SUBJECT_INVALID");
  } else if (["work", "koscode", "stars", "automation"].includes(mode)) {
    if (!/^[A-Za-z0-9_:.-]{1,256}$/u.test(subject)) throw Error("CUSTOM_MODE_SUBJECT_INVALID");
  } else throw Error("CUSTOM_MODE_INVALID");
};
const ids = (row: ModeGrant) => JSON.parse(row.operation_ids_json) as string[];

export class CustomConnectorModeStore {
  private starsAuthority?: StarsToolGuard;
  setStarsAuthority(guard: StarsToolGuard) {
    this.starsAuthority = guard;
  }

  constructor(
    private readonly db: DatabaseSync,
    private readonly drafts: CustomConnectorStore,
    private readonly now = Date.now
  ) {}

  workTarget(work: ManagerWork, graph: Parameters<typeof workIntegrationTarget>[2]) {
    return workIntegrationTarget(this.db, work, graph);
  }

  private tx<T>(scope: CustomScope, action: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.drafts.assertScope(scope);
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private rows(scope: CustomScope) {
    this.drafts.assertScope(scope);
    return this.db
      .prepare(
        "SELECT connector_id,mode,subject_id,revision,generation,operation_ids_json,expires_at FROM kosmora_custom_connector_mode_grants WHERE owner_id=? AND project_id=? ORDER BY connector_id,mode"
      )
      .all(scope.ownerId, scope.projectId) as ModeGrant[];
  }

  list(scope: CustomScope) {
    return this.rows(scope).map(({ operation_ids_json, ...row }) => ({
      ...row,
      operations: JSON.parse(operation_ids_json) as string[],
      available: row.expires_at > this.now(),
      execution_enabled: false
    }));
  }

  configure(
    scope: CustomScope,
    connector: string,
    input: {
      mode: CustomMode;
      subject_id?: string;
      revision: number;
      draft_sha256: string;
      operations: string[];
      expected_generation: string | null;
      lifetime_seconds: number;
    }
  ) {
    const subject = input.subject_id ?? "";
    validateMode(input.mode, subject);
    return this.tx(scope, () => {
      const saved = this.drafts.read(scope, connector);
      if (
        saved.state !== "draft" ||
        saved.revision !== input.revision ||
        saved.draft.draft_sha256 !== input.draft_sha256
      )
        throw Error("CUSTOM_REVISION_CONFLICT");
      if (
        !Number.isSafeInteger(input.lifetime_seconds) ||
        input.lifetime_seconds < 60 ||
        input.lifetime_seconds > 86400 ||
        !Array.isArray(input.operations) ||
        !input.operations.length ||
        input.operations.length > 8 ||
        new Set(input.operations).size !== input.operations.length ||
        input.operations.some((id) => !saved.draft.operations.some((op) => op.id === id))
      )
        throw Error("CUSTOM_MODE_GRANT_INVALID");
      const rows = this.rows(scope);
      const previous = rows.find(
        (row) =>
          row.connector_id === connector && row.mode === input.mode && row.subject_id === subject
      );
      if ((previous?.generation ?? null) !== input.expected_generation)
        throw Error("CUSTOM_MODE_CHANGED");
      const other = rows.filter(
        (row) =>
          row.mode === input.mode &&
          row.subject_id === subject &&
          row.connector_id !== connector &&
          row.expires_at > this.now()
      );
      if (other.reduce((total, row) => total + ids(row).length, 0) + input.operations.length > 8)
        throw Error("CUSTOM_MODE_TOOL_LIMIT");
      // Expired grants are not authority; deleting them also erases old proposals.
      this.db
        .prepare(
          "DELETE FROM kosmora_custom_connector_mode_grants WHERE owner_id=? AND expires_at<=?"
        )
        .run(scope.ownerId, this.now());
      this.db
        .prepare(
          "DELETE FROM kosmora_custom_connector_mode_grants WHERE owner_id=? AND project_id=? AND connector_id=? AND mode=? AND subject_id=?"
        )
        .run(scope.ownerId, scope.projectId, connector, input.mode, subject);
      const total = this.db
        .prepare("SELECT COUNT(*) n FROM kosmora_custom_connector_mode_grants WHERE owner_id=?")
        .get(scope.ownerId) as { n: number };
      if (total.n >= 32) throw Error("CUSTOM_MODE_GRANT_LIMIT");
      const generation = randomUUID();
      this.db
        .prepare(
          "INSERT INTO kosmora_custom_connector_mode_grants(owner_id,project_id,connector_id,mode,subject_id,revision,generation,operation_ids_json,expires_at) VALUES(?,?,?,?,?,?,?,?,?)"
        )
        .run(
          scope.ownerId,
          scope.projectId,
          connector,
          input.mode,
          subject,
          saved.revision,
          generation,
          JSON.stringify([...input.operations].sort()),
          this.now() + input.lifetime_seconds * 1000
        );
      return this.list(scope).find((row) => row.generation === generation)!;
    });
  }

  revoke(scope: CustomScope, generation: string) {
    return this.tx(scope, () => {
      const result = this.db
        .prepare(
          "DELETE FROM kosmora_custom_connector_mode_grants WHERE owner_id=? AND project_id=? AND generation=?"
        )
        .run(scope.ownerId, scope.projectId, generation);
      if (result.changes !== 1) throw Error("CUSTOM_MODE_CHANGED");
      return { revoked: true };
    });
  }

  private active(scope: CustomScope, generation: string, operation: string) {
    const row = this.rows(scope).find((item) => item.generation === generation);
    if (!row || row.expires_at <= this.now() || !ids(row).includes(operation))
      throw Error("CUSTOM_MODE_CHANGED");
    const saved = this.drafts.read(scope, row.connector_id);
    if (saved.revision !== row.revision || saved.state !== "draft")
      throw Error("CUSTOM_MODE_CHANGED");
    return { row, saved };
  }

  private plan(scope: CustomScope, generation: string, operation: string, args: unknown) {
    const { row, saved } = this.active(scope, generation, operation);
    const canonical = canonicalIntegrationArguments(args);
    const serialized = JSON.stringify(canonical);
    if (typeof serialized !== "string" || Buffer.byteLength(serialized) > 16_384)
      throw Error("CUSTOM_MODE_ARGUMENTS_LIMIT");
    // Both choices share a route, query, revision and proposal ID. Never pass the
    // comparison envelope through to a connector or relax its input schema.
    let primary = canonical;
    let alternative;
    if (
      canonical &&
      typeof canonical === "object" &&
      !Array.isArray(canonical) &&
      Object.hasOwn(canonical, "alternative_body")
    ) {
      const { alternative_body, ...base } = canonical as Record<string, unknown>;
      if (!base.body || !alternative_body) throw Error("CUSTOM_VARIANT_INVALID");
      primary = base;
      alternative = planCustomConnectorRequest(saved.draft, operation, {
        ...base,
        body: alternative_body
      });
    }
    const plan = planCustomConnectorRequest(saved.draft, operation, primary);
    if (
      alternative &&
      (!["POST", "PUT", "PATCH"].includes(plan.method) ||
        !plan.body ||
        !alternative.body ||
        plan.body === alternative.body)
    )
      throw Error("CUSTOM_VARIANT_INVALID");
    const sha = hash([
      scope.ownerId,
      scope.projectId,
      row.generation,
      row.mode,
      ...(row.subject_id ? [row.subject_id] : []),
      row.revision,
      operation,
      plan,
      ...(alternative ? [alternative] : [])
    ]);
    return { row, saved, plan, sha, serialized, primary, alternative };
  }

  propose(
    scope: CustomScope,
    generation: string,
    operation: string,
    args: unknown,
    requestId: string
  ) {
    if (!uuid.test(requestId)) throw Error("CUSTOM_MODE_REQUEST_INVALID");
    return this.tx(scope, () => {
      const planned = this.plan(scope, generation, operation, args);
      if (
        planned.row.mode === "stars" &&
        !this.starsAuthority?.(scope, planned.row.subject_id, {
          connector: planned.row.connector_id,
          operation,
          method: planned.plan.method
        })
      )
        throw Error("CUSTOM_MODE_CHANGED");
      const existing = this.db
        .prepare(
          "SELECT * FROM kosmora_custom_connector_mode_proposals WHERE generation=? AND proposal_id=?"
        )
        .get(generation, requestId) as Proposal | undefined;
      if (existing) {
        if (
          existing.plan_sha256 !== planned.sha ||
          existing.operation_id !== operation ||
          existing.arguments_json !== planned.serialized
        )
          throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
      } else {
        const count = this.db
          .prepare(
            "SELECT COUNT(*) n FROM kosmora_custom_connector_mode_proposals p JOIN kosmora_custom_connector_mode_grants g USING(generation) WHERE g.owner_id=? AND g.expires_at>?"
          )
          .get(scope.ownerId, this.now()) as { n: number };
        if (count.n >= 32) throw Error("CUSTOM_MODE_PROPOSAL_LIMIT");
        this.db
          .prepare(
            "INSERT INTO kosmora_custom_connector_mode_proposals(generation,proposal_id,operation_id,arguments_json,plan_sha256,created_at) VALUES(?,?,?,?,?,?)"
          )
          .run(generation, requestId, operation, planned.serialized, planned.sha, this.now());
      }
      return {
        status: "PROPOSAL_ONLY",
        ...(planned.alternative ? { variant_count: 2 } : {}),
        proposal_id: requestId,
        mode: planned.row.mode,
        subject_id: planned.row.subject_id,
        connector_id: planned.row.connector_id,
        generation,
        review_path: "/custom-integrations/" + encodeURIComponent(scope.projectId),
        external_dispatched: false,
        owner_review_required: true
      };
    });
  }

  proposals(scope: CustomScope) {
    return this.rows(scope)
      .filter((row) => row.expires_at > this.now())
      .flatMap((row) => {
        const items = this.db
          .prepare(
            "SELECT proposal_id,operation_id,created_at, CASE WHEN json_valid(arguments_json) THEN CASE WHEN json_type(arguments_json,'$.alternative_body')='object' THEN 2 ELSE 1 END ELSE 0 END AS variant_count FROM kosmora_custom_connector_mode_proposals WHERE generation=? ORDER BY created_at DESC"
          )
          .all(row.generation) as (Pick<Proposal, "proposal_id" | "operation_id" | "created_at"> & {
          variant_count: number;
        })[];
        return items.map((item) => ({
          ...item,
          generation: row.generation,
          connector_id: row.connector_id,
          mode: row.mode,
          subject_id: row.subject_id,
          revision: row.revision
        }));
      });
  }

  // Only proposals issued by the last draft of this exact child can be approved.
  // Never send another part's inputs, credentials, or earlier attempts to the critic.
  starsReviewInputs(work: ManagerWork) {
    if (work.stage !== "review" || !work.dag_binding?.bound) return [];
    const draftId = work.result_sources?.findLast((item) => item.stage === "draft")?.run_id;
    if (!draftId) return [];
    const scope = { ownerId: work.owner_id, projectId: work.project_id };
    const ids = new Set(
      Array.from({ length: 4 }, (_, i) => proposalRequestId([work.id, draftId, String(i)]))
    );
    return this.proposals(scope)
      .filter(
        (row) => row.mode === "stars" && row.subject_id === work.id && ids.has(row.proposal_id)
      )
      .flatMap((row) => {
        const proposal = this.review(scope, row.generation, row.proposal_id);
        if (
          !this.starsAuthority?.(scope, work.id, {
            connector: proposal.connector_id,
            operation: proposal.operation_id,
            method: proposal.plan.method
          })
        )
          return [];
        return {
          hash: integrationArgumentHash([row.generation, proposal]),
          input: {
            connector: proposal.connector_id,
            plan: proposal.plan,
            alternative_plan: proposal.alternative_plan
          }
        };
      });
  }

  // Derived after computing the proposal digest. This must not change an
  // existing approval or the digest a Stars critic reviewed.
  creationRead(scope: CustomScope, generation: string, operationId: string) {
    const { saved } = this.active(scope, generation, operationId);
    const issue =
      githubCreationRead(saved.draft, operationId) ?? gitlabCreationRead(saved.draft, operationId);
    if (issue) return { ...issue, kind: "issue" as const };
    const record = createdRecordRead(saved.draft, operationId);
    return record ? { ...record, kind: "record" as const } : undefined;
  }

  review(scope: CustomScope, generation: string, proposalId: string) {
    if (
      !this.rows(scope).some((row) => row.generation === generation && row.expires_at > this.now())
    )
      throw Error("CUSTOM_MODE_PROPOSAL_NOT_FOUND");
    const item = this.db
      .prepare(
        "SELECT * FROM kosmora_custom_connector_mode_proposals WHERE generation=? AND proposal_id=?"
      )
      .get(generation, proposalId) as Proposal | undefined;
    if (!item) throw Error("CUSTOM_MODE_PROPOSAL_NOT_FOUND");
    const args = JSON.parse(item.arguments_json) as unknown;
    const planned = this.plan(scope, generation, item.operation_id, args);
    if (planned.sha !== item.plan_sha256) throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
    // Only an explicitly declared read of the same single resource is eligible.
    // Never follow a URL supplied in a model output, POST response or redirect.
    const operation = planned.saved.draft.operations.find((op) => op.id === item.operation_id)!;
    const reads =
      planned.plan.body &&
      ["PATCH", "PUT"].includes(operation.method) &&
      operation.parameters.some((p) => p.location === "path")
        ? planned.saved.draft.operations.filter(
            (op) => op.method === "GET" && op.path === operation.path
          )
        : [];
    return {
      ...(reads.length === 1 ? { readback_operation_id: reads[0]!.id } : {}),
      proposal_id: proposalId,
      connector_id: planned.row.connector_id,
      revision: planned.row.revision,
      mode: planned.row.mode,
      subject_id: planned.row.subject_id,
      draft_sha256: planned.saved.draft.draft_sha256,
      operation_id: item.operation_id,
      arguments: planned.primary,
      ...(planned.alternative ? { alternative_plan: planned.alternative } : {}),
      plan: planned.plan,
      external_dispatched: false,
      execution_authorized: false
    };
  }

  tools(
    scope: CustomScope,
    mode: CustomMode,
    allowed: () => boolean,
    subject = "",
    task = ""
  ): ProjectServiceTool[] {
    try {
      validateMode(mode, subject);
      if (!allowed()) return [];
      const result: ProjectServiceTool[] = [];
      for (const row of this.rows(scope).filter(
        (item) => item.mode === mode && item.subject_id === subject && item.expires_at > this.now()
      )) {
        for (const operation of ids(row)) {
          const { saved } = this.active(scope, row.generation, operation);
          const op = saved.draft.operations.find((candidate) => candidate.id === operation)!;
          const permitted = () =>
            mode !== "stars" ||
            this.starsAuthority?.(scope, subject, {
              connector: row.connector_id,
              operation,
              method: op.method
            }) === true;
          if (!permitted()) continue;
          const pathFields = op.parameters.filter((field) => field.location === "path");
          const queryFields = op.parameters.filter((field) => field.location === "query");
          const compare = op.body && ["POST", "PUT", "PATCH"].includes(op.method);
          const parameters = {
            type: "object",
            properties: {
              ...(pathFields.length ? { path: connectorObjectSchema(pathFields) } : {}),
              ...(queryFields.length ? { query: connectorObjectSchema(queryFields) } : {}),
              ...(op.body ? { body: connectorObjectSchema(op.body.fields) } : {}),
              ...(compare && op.body
                ? { alternative_body: connectorObjectSchema(op.body.fields) }
                : {})
            },
            required: [
              ...(pathFields.some((field) => field.required) ? ["path"] : []),
              ...(queryFields.some((field) => field.required) ? ["query"] : []),
              ...(op.body?.required ? ["body"] : [])
            ],
            additionalProperties: false
          };
          const active = () => {
            try {
              if (!allowed() || !permitted()) return false;
              this.active(scope, row.generation, operation);
              return true;
            } catch {
              return false;
            }
          };
          result.push({
            proposalTarget: { method: op.method, path: op.path, connector: row.connector_id },
            active,
            bindProposalToRun: mode === "chat" || mode === "project_chat",
            definition: {
              type: "function",
              function: {
                name:
                  "custom_plan_" +
                  hash([mode, subject, row.generation, row.connector_id, operation]).slice(0, 24),
                description:
                  "Prepare an owner-review proposal only for " +
                  row.connector_id +
                  " " +
                  op.method +
                  " " +
                  op.path +
                  ". Does not access the remote service or execute an operation." +
                  (compare
                    ? " When asked for two options, supply body and alternative_body as distinct full payloads in ONE call for the same target. The owner can choose only one."
                    : ""),
                parameters
              }
            },
            invoke: (args, requestId) => {
              if (!active()) return Promise.reject(Error("CUSTOM_MODE_CHANGED"));
              return Promise.resolve(
                this.propose(scope, row.generation, operation, args, requestId)
              );
            }
          });
        }
      }
      return result.length <= 8 ? orderConnectorTools(result, task) : [];
    } catch {
      return [];
    }
  }
}
