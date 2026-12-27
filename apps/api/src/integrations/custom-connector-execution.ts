import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PolicyStore } from "@cosmora/db";
import { GuardedToolRuntime } from "@cosmora/tool-runtime";
import { canonicalIntegrationArguments } from "../integration-request-key.js";
import type { CustomScope } from "./custom-connector-store.js";
import type { CustomConnectorGrantStore } from "./custom-connector-grant-store.js";
import { planCustomConnectorRequest } from "./custom-connector-request.js";
import { hasConnectorSocket } from "./custom-connector-isolation.js";
import { executeIsolatedHttpsRequest, usableVersion } from "./custom-connector-https.js";
import {
  checkedIssueNumber,
  compareGithubIssue,
  githubMismatchFields
} from "./custom-connector-github-issue.js";

type Call = {
  revision: number;
  generation: string;
  operation_id: string;
  request_id: string;
  arguments: unknown;
  reviewed_plan_sha256: string;
};
type Choice = "primary" | "alternative" | "single";
type Selection = {
  variant: Choice;
  binding: string;
  verifyBody?: string;
  snapshot?: boolean;
  issueCreation?: boolean;
  readAttempt?: number;
};
const requestKey = (id: string, request: string) => "custom:" + id + ":" + request;
const readKey = (key: string, attempt: number) =>
  key + ":readback" + (attempt ? ":" + attempt : "");
const selectionTag = (choice: Selection) => "proposal:" + choice.binding + ":" + choice.variant;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const conflict = (value: unknown) =>
  !!value &&
  typeof value === "object" &&
  "version_conflict" in value &&
  value.version_conflict === true;

// An echo can reveal a contradiction, but cannot prove a durable remote change.
// Only report field names to the current session. Never store service content.
export function compareReturnedFields(
  body: string,
  status: number,
  response: unknown,
  url?: string
) {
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
  const issue = url && compareGithubIssue(url, expected, status, actual);
  if (issue) return issue;
  const fields = Object.keys(expected);
  if (!fields.length) return { state: "unavailable" as const };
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

type Check = ReturnType<typeof compareReturnedFields>;
function readReceipt(status: number | null, url: string, checked: Check) {
  const missing = "missing" in checked ? checked.missing : undefined;
  const different = "different" in checked ? checked.different : undefined;
  const missingNames = githubMismatchFields(url, missing);
  const differentNames = githubMismatchFields(url, different);
  return {
    http_status: status,
    external_effect_verified: false,
    readback: {
      state: checked.state,
      missing: missing?.length ?? 0,
      different: different?.length ?? 0
    },
    ...(missingNames &&
    differentNames &&
    missingNames.length === missing?.length &&
    differentNames.length === different?.length
      ? { github_fields: { missing: missingNames, different: differentNames } }
      : {})
  };
}
type ReadReceipt = ReturnType<typeof readReceipt>;
function restoredCheck(receipt: ReadReceipt) {
  return {
    status: "EXECUTED" as const,
    replayed: true,
    receipt: {
      http_status: receipt.http_status,
      external_effect_verified: false,
      readback: receipt.readback
    },
    ...(receipt.github_fields
      ? {
          response_comparison: {
            state: receipt.readback.state,
            ...receipt.github_fields
          }
        }
      : {})
  };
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

  private approvalStatus(status: string, confirmationId: string | null) {
    if (status !== "WAITING_CONFIRMATION" && status !== "READY") return null;
    const approval = confirmationId ? this.policy.getConfirmation(confirmationId) : null;
    const required = status === "READY" ? "APPROVED" : "PENDING";
    if (
      !approval ||
      approval.status !== required ||
      !(Date.parse(approval.expires_at) > Date.now())
    )
      return { status: "PAUSED" as const };
    return status === "READY" ? { status } : { status, confirmation_id: approval.confirmation_id };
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
    if (status === "SUCCEEDED" && conflict(saved.result))
      return { variant, status: "VERSION_CONFLICT" as const };
    const result = saved.result;
    let github_issue_number: number | undefined;
    if (
      status === "SUCCEEDED" &&
      result &&
      typeof result === "object" &&
      "sealed_issue" in result &&
      typeof result.sealed_issue === "string" &&
      "http_status" in result &&
      result.http_status === 201
    ) {
      const current = this.grants.status(scope, id).grant;
      const operation = current?.operations.find((op) => saved.intent.object_ids.includes(op));
      if (current && operation && saved.intent.object_ids.includes("grant:" + current.generation)) {
        try {
          const value = this.grants
            .recordVersion(
              scope,
              id,
              current.revision,
              current.generation,
              operation,
              selectionTag({ binding, variant }),
              "github-issue-number"
            )
            .open(result.sealed_issue);
          if (/^[1-9]\d*$/u.test(value) && Number.isSafeInteger(Number(value)))
            github_issue_number = Number(value);
        } catch {
          // A revoked grant or unreadable handle never authorizes a new write or a guessed GET.
        }
      }
    }
    return {
      variant,
      ...(github_issue_number ? { github_issue_number } : {}),
      ...(this.approvalStatus(status, saved.confirmation_id) ?? { status })
    };
  }

  // Only unavailable reads advance. Concurrent previews see the same slot and
  // an old approval can never execute a new attempt. The grant caps all calls.
  readProgress(
    scope: CustomScope,
    id: string,
    requestId: string,
    choice: Selection,
    operation: string,
    grant?: string
  ) {
    const current = this.grants.status(scope, id).grant;
    if (
      !current ||
      (grant && current.generation !== grant) ||
      !current.operations.includes(operation)
    ) {
      if (grant) throw Error("CUSTOM_GRANT_CHANGED");
      return { attempt: 0, last: undefined };
    }
    // Historical cards stay accessible after reconnect, but a new grant
    // cannot inherit another account's receipt or permission to check it.
    if (!grant) {
      try {
        this.grants.assertActive(scope, id, current.revision, current.generation, operation);
      } catch {
        return { attempt: 0, last: undefined };
      }
    }
    let last: ReturnType<typeof restoredCheck> | undefined;
    for (let attempt = 0; attempt <= current.max_calls; attempt++) {
      const saved = this.policy.getOperation(
        scope.projectId,
        readKey(requestKey(id, requestId), attempt)
      );
      if (!saved) {
        if (grant && current.calls_admitted >= current.max_calls) throw Error("CUSTOM_GRANT_LIMIT");
        return { attempt, last };
      }
      if (!grant && !saved.intent.object_ids.includes("grant:" + current.generation))
        return { attempt: 0, last: undefined };
      if (
        saved.actor_id !== scope.ownerId ||
        saved.project_id !== scope.projectId ||
        ![selectionTag(choice), "grant:" + current.generation, operation].every((item) =>
          saved.intent.object_ids.includes(item)
        )
      )
        throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
      if (saved.status !== "SUCCEEDED") {
        const approval = this.approvalStatus(saved.status, saved.confirmation_id);
        if (grant && approval && current.calls_admitted >= current.max_calls)
          throw Error("CUSTOM_GRANT_LIMIT");
        return { attempt, last: approval ?? { status: saved.status } };
      }
      const receipt = saved.result as ReadReceipt | null;
      if (!receipt?.readback) throw Error("CUSTOM_READBACK_UNAVAILABLE");
      last = restoredCheck(receipt);
      if (receipt.readback.state !== "unavailable") return { attempt, last };
    }
    throw Error("CUSTOM_GRANT_LIMIT");
  }

  private versionReceipt(
    scope: CustomScope,
    id: string,
    requestId: string,
    binding: string,
    grant?: string
  ) {
    const saved = this.policy.getOperation(
      scope.projectId,
      requestKey(id, requestId) + ":snapshot"
    );
    if (!saved) return null;
    if (
      saved.actor_id !== scope.ownerId ||
      saved.project_id !== scope.projectId ||
      !saved.intent.object_ids.includes(selectionTag({ binding, variant: "single" })) ||
      (grant && !saved.intent.object_ids.includes("grant:" + grant))
    )
      throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
    const result = saved.result;
    const envelope =
      saved.status === "SUCCEEDED" &&
      result &&
      typeof result === "object" &&
      "sealed_version" in result &&
      typeof result.sealed_version === "string"
        ? result.sealed_version
        : undefined;
    return {
      status: saved.status,
      envelope,
      confirmation_id: saved.confirmation_id
    };
  }

  snapshotStatus(scope: CustomScope, id: string, requestId: string, binding: string) {
    const data = this.versionReceipt(scope, id, requestId, binding);
    if (!data) return null;
    return {
      ...(this.approvalStatus(data.status, data.confirmation_id) ?? {
        status: data.status
      }),
      version_available: !!data.envelope
    };
  }

  private writeVersion(
    scope: CustomScope,
    id: string,
    call: Omit<Call, "reviewed_plan_sha256">,
    binding?: string
  ) {
    const data = this.versionReceipt(scope, id, call.request_id, binding ?? "", call.generation);
    if (!data) return undefined;
    if (!binding || !data.envelope) throw Error("CUSTOM_VERSION_REQUIRED");
    const tag = this.grants
      .recordVersion(scope, id, call.revision, call.generation, call.operation_id, binding)
      .open(data.envelope);
    if (!usableVersion(tag)) throw Error("CUSTOM_VERSION_INVALID");
    return tag;
  }

  private assertRunning(scope: CustomScope) {
    if (!this.transportReady()) throw Error("CUSTOM_EGRESS_UNAVAILABLE");
    if (this.stopped(scope)) throw Error("CUSTOM_EXECUTION_STOPPED");
  }

  plan(
    scope: CustomScope,
    id: string,
    call: Omit<Call, "request_id" | "reviewed_plan_sha256">,
    decision?: { requestId: string; binding: string },
    readAttempt = 0
  ) {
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
    const tag = decision
      ? this.writeVersion(scope, id, { ...call, request_id: decision.requestId }, decision.binding)
      : undefined;
    return {
      plan,
      ...(tag ? { protected_write: true } : {}),
      reviewed_plan_sha256: hash(
        JSON.stringify([
          scope.ownerId,
          scope.projectId,
          id,
          call.revision,
          call.generation,
          plan,
          ...(readAttempt ? ["readback-attempt", readAttempt] : []),
          ...(tag ? ["if-match", decision!.binding, tag] : [])
        ])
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
    const verify = requestedSelection?.verifyBody;
    const snapshot = requestedSelection?.snapshot;
    const write = !verify && !snapshot;
    const attempt = requestedSelection?.readAttempt ?? 0;
    const reviewed = this.plan(
      scope,
      id,
      call,
      write && requestedSelection
        ? { requestId: call.request_id, binding: requestedSelection.binding }
        : undefined,
      attempt
    );
    if (reviewed.reviewed_plan_sha256 !== call.reviewed_plan_sha256)
      throw Error("CUSTOM_PLAN_CHANGED");
    if ((verify || snapshot) && (reviewed.plan.method !== "GET" || reviewed.plan.body))
      throw Error("CUSTOM_READBACK_UNAVAILABLE");
    const baseKey = requestKey(id, call.request_id);
    const key = verify ? readKey(baseKey, attempt) : baseKey + (snapshot ? ":snapshot" : "");
    const ifMatch = write
      ? this.writeVersion(scope, id, call, requestedSelection?.binding)
      : undefined;
    const checkVersion = () => {
      if (snapshot && this.policy.getOperation(scope.projectId, baseKey))
        throw Error("CUSTOM_VERSION_TOO_LATE");
      if (write && this.writeVersion(scope, id, call, requestedSelection?.binding) !== ifMatch)
        throw Error("CUSTOM_VERSION_REQUIRED");
    };
    checkVersion();
    // Preserve legacy single-action approvals issued before proposal tagging.
    const previous =
      requestedSelection?.variant === "single" && write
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
      checkVersion();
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
          ...(ifMatch ? { ifMatch } : {}),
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
        }).catch((error: unknown) => {
          if (!verify) throw error;
          return null;
        });
        guard();
        if (!result) return readReceipt(null, reviewed.plan.url, { state: "unavailable" });
        if (snapshot && requestedSelection) {
          const tag =
            result.status === 200 &&
            result.body &&
            typeof result.body === "object" &&
            !Array.isArray(result.body) &&
            usableVersion(result.etag)
              ? result.etag
              : undefined;
          if (tag) transient = result.body;
          return {
            http_status: result.status,
            external_effect_verified: false,
            ...(tag
              ? {
                  sealed_version: this.grants
                    .recordVersion(
                      scope,
                      id,
                      call.revision,
                      call.generation,
                      call.operation_id,
                      requestedSelection.binding
                    )
                    .seal(tag)
                }
              : {})
          };
        }
        if (ifMatch && result.status === 412)
          return {
            http_status: 412,
            version_conflict: true,
            external_effect_verified: false
          };
        if (verify) {
          const checked = compareReturnedFields(
            verify,
            result.status,
            result.body,
            reviewed.plan.url
          );
          comparison = checked;
          return readReceipt(result.status, reviewed.plan.url, checked);
        }
        transient = result.body;
        if (reviewed.plan.body && ["POST", "PATCH", "PUT"].includes(reviewed.plan.method))
          comparison = compareReturnedFields(
            reviewed.plan.body,
            result.status,
            result.body,
            reviewed.plan.url
          );
        const number =
          selection?.issueCreation && reviewed.plan.method === "POST"
            ? checkedIssueNumber(reviewed.plan.url, result.status, result.body)
            : undefined;
        return {
          http_status: result.status,
          ...(number && selection
            ? {
                sealed_issue: this.grants
                  .recordVersion(
                    scope,
                    id,
                    call.revision,
                    call.generation,
                    call.operation_id,
                    selectionTag(selection),
                    "github-issue-number"
                  )
                  .seal(String(number))
              }
            : {}),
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
        ...(selection ? [selectionTag(selection)] : []),
        ...(ifMatch ? ["if-match"] : [])
      ],
      purpose:
        (snapshot
          ? "Сохранить версию записи до изменения · "
          : verify
            ? "Сверить сохранённые поля, только чтение · "
            : ifMatch
              ? "Изменить только проверенную версию · "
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
      // Only a protected mutation may coexist with a successful snapshot.
      ...(snapshot
        ? { confirmationConflictKey: baseKey }
        : write && !ifMatch
          ? { confirmationConflictKey: baseKey + ":snapshot" }
          : {}),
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
      const common = {
        status: outcome.status,
        operation_id: outcome.verdict.operation_id
      };
      if (outcome.status === "WAITING_CONFIRMATION")
        return {
          ...common,
          ...this.approvalStatus(outcome.status, outcome.confirmation.confirmation_id)
        };
      if (outcome.status !== "EXECUTED") return common;
      if (snapshot) {
        const result = outcome.result;
        const available =
          !!result &&
          typeof result === "object" &&
          "sealed_version" in result &&
          typeof result.sealed_version === "string";
        return {
          ...common,
          replayed: outcome.replayed,
          version_available: available,
          ...(available && transient ? { before: transient } : {})
        };
      }
      if (ifMatch && conflict(outcome.result))
        return {
          ...common,
          status: "VERSION_CONFLICT" as const,
          replayed: outcome.replayed
        };
      if (verify)
        return {
          ...common,
          ...restoredCheck(outcome.result as ReadReceipt),
          replayed: outcome.replayed,
          ...(comparison ? { response_comparison: comparison } : {})
        };
      const receipt = outcome.result;
      const created = requestedSelection?.issueCreation
        ? this.decision(scope, id, call.request_id, requestedSelection.binding, call.generation)
        : null;
      return {
        ...common,
        ...(created && "github_issue_number" in created && created.github_issue_number
          ? { github_issue_number: created.github_issue_number }
          : {}),
        receipt:
          receipt && typeof receipt === "object" && "sealed_issue" in receipt
            ? Object.fromEntries(Object.entries(receipt).filter(([key]) => key !== "sealed_issue"))
            : receipt,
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
