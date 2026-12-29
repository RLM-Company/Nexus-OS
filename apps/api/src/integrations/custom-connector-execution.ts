import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CapabilityGrant } from "@cosmora/contracts";
import type { PolicyStore } from "@cosmora/db";
import { GuardedToolRuntime } from "@cosmora/tool-runtime";
import { accountOperation, providerAccount, parseAccount } from "./custom-connector-account.js";
import type { RecordMapping } from "@cosmora/core/connector-records";
import { createdRecordId, recordId, recordFields } from "./custom-connector-created-record.js";
import {
  checkedGitlabIid,
  compareGitlabIssue,
  gitlabMismatchFields
} from "./custom-connector-gitlab-issue.js";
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

// An explicit per-operation grant bounds private API use. It cannot
// establish extra policy conditions, file scopes or other scoped powers.
export function supportsConnectorScope(caps: CapabilityGrant[]) {
  const required = ["integration.private.use", "external.communicate", "workspace.write"];
  return (
    caps.length === required.length &&
    required.every((id) =>
      caps.some(
        (entry) =>
          entry.capability_id === id &&
          !entry.scope.length &&
          !entry.conditions.length &&
          (entry.mode === "AUTONOMOUS" ||
            entry.mode === "FULL" ||
            (id === "integration.private.use" && entry.mode === "SCOPED"))
      )
    )
  );
}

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
  conflictCheck?: boolean;
  snapshot?: boolean;
  issueCreation?: boolean;
  recordCreation?: { numeric: boolean };
  expectedRecord?: string | number;
  recordMapping?: RecordMapping;
  readAttempt?: number;
};
const requestKey = (id: string, request: string) => "custom:" + id + ":" + request;
// A read started while a write was RESERVED cannot stand in for a fresh
// comparison after the service rejected that write.
const readKey = (key: string, attempt: number, conflictCheck = false) =>
  key + (conflictCheck ? ":conflict" : ":readback") + (attempt ? ":" + attempt : "");
const selectionTag = (choice: Selection) => "proposal:" + choice.binding + ":" + choice.variant;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const accountKey = (id: string, generation: string) => "custom-account:" + id + ":" + generation;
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
  const issue =
    url &&
    (compareGithubIssue(url, expected, status, actual) ??
      compareGitlabIssue(url, expected, status, actual));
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
function readReceipt(
  status: number | null,
  url: string,
  checked: Check,
  {
    verifiedBody,
    identityUnconfirmed
  }: { verifiedBody?: string; identityUnconfirmed?: boolean } = {}
) {
  const missing = "missing" in checked ? checked.missing : undefined;
  const different = "different" in checked ? checked.different : undefined;
  const missingNames = githubMismatchFields(url, missing) ?? gitlabMismatchFields(url, missing);
  const differentNames =
    githubMismatchFields(url, different) ?? gitlabMismatchFields(url, different);
  // Generic field names may contain private information. Persist only
  // positions in the immutable selected request, never names or values.
  const keys =
    !missingNames && verifiedBody && (missing?.length || different?.length)
      ? Object.keys(JSON.parse(verifiedBody) as Record<string, unknown>).sort()
      : undefined;
  return {
    http_status: status,
    ...(keys
      ? {
          field_positions: {
            missing: (missing ?? []).map((key) => keys.indexOf(key)),
            different: (different ?? []).map((key) => keys.indexOf(key))
          }
        }
      : {}),
    external_effect_verified: false,
    readback: {
      state: checked.state,
      ...(identityUnconfirmed ? { identity_unconfirmed: true } : {}),
      missing: missing?.length ?? 0,
      different: different?.length ?? 0
    },
    ...(missingNames &&
    differentNames &&
    missingNames.length === missing?.length &&
    differentNames.length === different?.length
      ? { issue_fields: { missing: missingNames, different: differentNames } }
      : {})
  };
}
type ReadReceipt = ReturnType<typeof readReceipt> & {
  github_fields?: { missing: string[]; different: string[] };
};
function restoredCheck(receipt: ReadReceipt, verifiedBody?: string) {
  const positions = receipt.field_positions;
  const keys =
    positions && verifiedBody
      ? Object.keys(JSON.parse(verifiedBody) as Record<string, unknown>).sort()
      : [];
  const fields =
    receipt.issue_fields ??
    receipt.github_fields ??
    (positions &&
    keys.length &&
    [...positions.missing, ...positions.different].every(
      (i) => Number.isSafeInteger(i) && i >= 0 && i < keys.length
    )
      ? {
          missing: positions.missing.map((i) => keys[i]!),
          different: positions.different.map((i) => keys[i]!)
        }
      : undefined);
  return {
    status: "EXECUTED" as const,
    replayed: true,
    receipt: {
      http_status: receipt.http_status,
      external_effect_verified: false,
      readback: receipt.readback
    },
    ...(fields
      ? {
          response_comparison: {
            state: receipt.readback.state,
            ...fields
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
    const active = this.grants.status(scope, id).grant;
    const connection =
      active?.check_account && saved.intent.object_ids.includes("grant:" + active.generation)
        ? this.connection(scope, id)
        : null;
    const check = connection?.account_check;
    const result = saved.result;
    let github_issue_number: number | undefined;
    let gitlab_issue_iid: number | undefined;
    let created_record_id: number | string | undefined;
    if (
      status === "SUCCEEDED" &&
      result &&
      typeof result === "object" &&
      ("sealed_issue" in result || "sealed_record" in result) &&
      "http_status" in result &&
      result.http_status === 201
    ) {
      const current = active;
      const generic = "sealed_record" in result;
      const envelope = generic ? result.sealed_record : result.sealed_issue;
      const gitlab = "issue_provider" in result && result.issue_provider === "GitLab";
      const operation = current?.operations.find((op) => saved.intent.object_ids.includes(op));
      if (
        typeof envelope === "string" &&
        current &&
        operation &&
        saved.intent.object_ids.includes("grant:" + current.generation)
      ) {
        try {
          const value = this.grants
            .recordVersion(
              scope,
              id,
              current.revision,
              current.generation,
              operation,
              selectionTag({ binding, variant }),
              generic ? "created-record-id" : gitlab ? "gitlab-issue-iid" : "github-issue-number"
            )
            .open(envelope);
          if (generic) {
            created_record_id = recordId(
              JSON.parse(Buffer.from(value, "base64url").toString("utf8"))
            );
          } else if (/^[1-9]\d*$/u.test(value) && Number.isSafeInteger(Number(value))) {
            if (gitlab) gitlab_issue_iid = Number(value);
            else github_issue_number = Number(value);
          }
        } catch {
          // A revoked grant or unreadable handle never authorizes a new write or a guessed GET.
        }
      }
    }
    return {
      variant,
      ...(check && "account" in check ? { account: check.account } : {}),
      ...(github_issue_number ? { github_issue_number } : {}),
      ...(gitlab_issue_iid ? { gitlab_issue_iid } : {}),
      ...(created_record_id !== undefined ? { created_record_id } : {}),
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
        readKey(requestKey(id, requestId), attempt, choice.conflictCheck)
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
      last = restoredCheck(receipt, choice.verifyBody);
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

  // Only the owner sees this projection. Never include a profile in the
  // model's tool list, draft, policy input or the stored operation result.
  accountStatus(scope: CustomScope, id: string, generation: string, revision: number) {
    const { saved, row } = this.grants.assertActive(
      scope,
      id,
      revision,
      generation,
      accountOperation
    );
    const endpoint = providerAccount(saved.draft.base_url)!;
    const operation = this.policy.getOperation(scope.projectId, accountKey(id, generation));
    if (!operation)
      return { ...endpoint, status: row.calls_admitted >= row.max_calls ? "LIMIT" : "UNVERIFIED" };
    if (
      operation.actor_id !== scope.ownerId ||
      operation.project_id !== scope.projectId ||
      ![accountOperation, "grant:" + generation, "custom:" + id].every((tag) =>
        operation.intent.object_ids.includes(tag)
      )
    )
      throw Error("CUSTOM_GRANT_CHANGED");
    const pending = this.approvalStatus(operation.status, operation.confirmation_id);
    if (pending) return { ...endpoint, ...pending };
    const receipt = operation.result;
    if (
      operation.status === "SUCCEEDED" &&
      receipt &&
      typeof receipt === "object" &&
      "sealed_account" in receipt &&
      typeof receipt.sealed_account === "string"
    ) {
      try {
        const encoded = this.grants
          .recordVersion(
            scope,
            id,
            revision,
            generation,
            accountOperation,
            endpoint.provider,
            "verified-account"
          )
          .open(receipt.sealed_account);
        const account = parseAccount(
          endpoint.provider,
          JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
        );
        if (account) return { ...endpoint, status: "VERIFIED", account };
      } catch {
        // A corrupt or rotated envelope cannot authorize a mutation.
      }
    }
    return { ...endpoint, status: "UNAVAILABLE" };
  }

  connection(
    scope: CustomScope,
    id: string
  ): ReturnType<CustomConnectorGrantStore["status"]> & {
    account_check?: ReturnType<CustomConnectorExecution["accountStatus"]>;
  } {
    const value = this.grants.status(scope, id);
    const grant = value.grant;
    if (!grant?.check_account) return value;
    try {
      return {
        ...value,
        account_check: this.accountStatus(scope, id, grant.generation, grant.revision)
      };
    } catch {
      return value;
    }
  }

  verifyAccount(
    scope: CustomScope,
    id: string,
    revision: number,
    generation: string,
    provider: string,
    assertContext: () => void
  ) {
    assertContext();
    const { row } = this.grants.assertActive(scope, id, revision, generation, accountOperation);
    const current = this.accountStatus(scope, id, generation, revision);
    if (current.provider !== provider) throw Error("CUSTOM_ACCOUNT_CHANGED");
    if (!["UNVERIFIED", "WAITING_CONFIRMATION", "READY"].includes(current.status)) return current;
    if (row.calls_admitted >= row.max_calls) throw Error("CUSTOM_GRANT_LIMIT");
    const call = {
      revision,
      generation,
      operation_id: accountOperation,
      arguments: {},
      request_id: generation
    };
    const { reviewed_plan_sha256 } = this.plan(scope, id, call);
    return this.invoke(scope, id, { ...call, reviewed_plan_sha256 }, assertContext);
  }

  plan(
    scope: CustomScope,
    id: string,
    call: Omit<Call, "request_id" | "reviewed_plan_sha256">,
    decision?: { requestId: string; binding: string },
    readAttempt = 0,
    conflictBinding?: string
  ) {
    this.assertRunning(scope);
    const { saved, row } = this.grants.assertActive(
      scope,
      id,
      call.revision,
      call.generation,
      call.operation_id
    );
    const identity =
      call.operation_id === accountOperation ? providerAccount(saved.draft.base_url) : null;
    const plan: ReturnType<typeof planCustomConnectorRequest> = identity
      ? {
          operation_id: accountOperation,
          method: "GET",
          url: identity.url,
          confirmation_required: true
        }
      : planCustomConnectorRequest(
          saved.draft,
          call.operation_id,
          canonicalIntegrationArguments(call.arguments)
        );
    const check =
      !identity && row.account_check === 1
        ? this.accountStatus(scope, id, call.generation, call.revision)
        : null;
    const account = check && "account" in check ? check.account : undefined;
    if (check && !account && plan.method !== "GET") throw Error("CUSTOM_ACCOUNT_REQUIRED");
    const tag = decision
      ? this.writeVersion(scope, id, { ...call, request_id: decision.requestId }, decision.binding)
      : undefined;
    return {
      plan,
      ...(account ? { account } : {}),
      ...(tag ? { protected_write: true } : {}),
      reviewed_plan_sha256: hash(
        JSON.stringify([
          scope.ownerId,
          scope.projectId,
          id,
          call.revision,
          call.generation,
          plan,
          ...(account && plan.method !== "GET"
            ? ["verified-account", account.provider, account.id]
            : []),
          ...(conflictBinding ? ["conflict-check", conflictBinding] : []),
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
    const account = call.operation_id === accountOperation;
    const write = !verify && !snapshot && !account;
    const attempt = requestedSelection?.readAttempt ?? 0;
    const reviewed = this.plan(
      scope,
      id,
      call,
      write && requestedSelection
        ? { requestId: call.request_id, binding: requestedSelection.binding }
        : undefined,
      attempt,
      requestedSelection?.conflictCheck ? requestedSelection.binding : undefined
    );
    if (reviewed.reviewed_plan_sha256 !== call.reviewed_plan_sha256)
      throw Error("CUSTOM_PLAN_CHANGED");
    if ((verify || snapshot) && (reviewed.plan.method !== "GET" || reviewed.plan.body))
      throw Error("CUSTOM_READBACK_UNAVAILABLE");
    const baseKey = requestKey(id, call.request_id);
    const key = account
      ? accountKey(id, call.generation)
      : verify
        ? readKey(baseKey, attempt, requestedSelection?.conflictCheck)
        : baseKey + (snapshot ? ":snapshot" : "");
    const ifMatch = write
      ? this.writeVersion(scope, id, call, requestedSelection?.binding)
      : undefined;
    const checkVersion = () => {
      if (requestedSelection?.conflictCheck) {
        const rejected = this.decision(
          scope,
          id,
          call.request_id,
          requestedSelection.binding,
          call.generation
        );
        if (
          !verify ||
          snapshot ||
          rejected?.status !== "VERSION_CONFLICT" ||
          rejected.variant !== requestedSelection.variant
        )
          throw Error("CUSTOM_READBACK_NOT_READY");
      }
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
      validateScopedExecution: (_input, verdict) =>
        supportsConnectorScope(verdict.evaluated_capabilities),
      resolveCapabilities: () => [
        "integration.private.use",
        "external.communicate",
        "workspace.write"
      ],
      execute: async () => {
        guard();
        if (!account)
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
          approvedBaseUrl: account
            ? new URL(reviewed.plan.url).origin
            : this.grants.assertActive(scope, id, call.revision, call.generation, call.operation_id)
                .saved.draft.base_url,
          credential,
          assertActive: guard,
          signal: controller.signal
        }).catch((error: unknown) => {
          if (!verify && !account) throw error;
          return null;
        });
        guard();
        if (account) {
          const provider = providerAccount(
            this.grants.assertActive(scope, id, call.revision, call.generation, accountOperation)
              .saved.draft.base_url
          )!.provider;
          const profile = result?.status === 200 ? parseAccount(provider, result.body) : null;
          if (!profile) return { verified: false };
          const minimal = {
            [provider === "GitHub" ? "login" : "username"]: profile.login,
            id: profile.id
          };
          const encoded = Buffer.from(JSON.stringify(minimal)).toString("base64url");
          return {
            sealed_account: this.grants
              .recordVersion(
                scope,
                id,
                call.revision,
                call.generation,
                accountOperation,
                provider,
                "verified-account"
              )
              .seal(encoded)
          };
        }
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
          const record = requestedSelection?.expectedRecord;
          const fields =
            record === undefined
              ? result.body
              : recordFields(result.body, record, requestedSelection?.recordMapping);
          if (record !== undefined && (result.status !== 200 || !fields)) {
            comparison = { state: "unavailable" };
            return readReceipt(result.status, reviewed.plan.url, comparison, {
              identityUnconfirmed: result.status === 200
            });
          }
          const checked = compareReturnedFields(verify, result.status, fields, reviewed.plan.url);
          comparison = checked;
          return readReceipt(result.status, reviewed.plan.url, checked, { verifiedBody: verify });
        }
        const mapping = selection?.recordMapping;
        // A custom envelope may contain unrelated account or service metadata.
        // Return only the reviewed ID and comparison for explicitly mapped operations.
        if (!mapping) transient = result.body;
        const record =
          selection?.recordCreation && reviewed.plan.method === "POST" && reviewed.plan.body
            ? createdRecordId(
                result.status,
                result.body,
                selection.recordCreation.numeric,
                reviewed.plan.body,
                mapping
              )
            : undefined;
        if (reviewed.plan.body && ["POST", "PATCH", "PUT"].includes(reviewed.plan.method)) {
          const fields = mapping
            ? record === undefined
              ? undefined
              : recordFields(result.body, record, mapping, "created")
            : result.body;
          comparison = compareReturnedFields(
            reviewed.plan.body,
            result.status,
            fields,
            reviewed.plan.url
          );
        }
        const iid =
          selection?.issueCreation && reviewed.plan.method === "POST"
            ? checkedGitlabIid(reviewed.plan.url, result.status, result.body)
            : undefined;
        const number =
          iid ??
          (selection?.issueCreation && reviewed.plan.method === "POST"
            ? checkedIssueNumber(reviewed.plan.url, result.status, result.body)
            : undefined);
        return {
          http_status: result.status,
          ...(record !== undefined && selection
            ? {
                sealed_record: this.grants
                  .recordVersion(
                    scope,
                    id,
                    call.revision,
                    call.generation,
                    call.operation_id,
                    selectionTag(selection),
                    "created-record-id"
                  )
                  .seal(Buffer.from(JSON.stringify(record)).toString("base64url"))
              }
            : {}),
          ...(number && selection
            ? {
                ...(iid ? { issue_provider: "GitLab" } : {}),
                sealed_issue: this.grants
                  .recordVersion(
                    scope,
                    id,
                    call.revision,
                    call.generation,
                    call.operation_id,
                    selectionTag(selection),
                    iid ? "gitlab-issue-iid" : "github-issue-number"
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
        (account
          ? "Проверить аккаунт · GET " + reviewed.plan.url + " · только логин и ID · "
          : snapshot
            ? "Сохранить версию записи до изменения · "
            : requestedSelection?.conflictCheck
              ? "Сравнить поля после отказа в записи, только чтение · "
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
      if (account) return this.accountStatus(scope, id, call.generation, call.revision);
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
          ...restoredCheck(outcome.result as ReadReceipt, verify),
          replayed: outcome.replayed,
          ...(comparison ? { response_comparison: comparison } : {})
        };
      const receipt = outcome.result;
      const created =
        requestedSelection?.issueCreation || requestedSelection?.recordCreation
          ? this.decision(scope, id, call.request_id, requestedSelection.binding, call.generation)
          : null;
      return {
        ...common,
        ...(created && "created_record_id" in created && created.created_record_id !== undefined
          ? { created_record_id: created.created_record_id }
          : {}),
        ...(created && "gitlab_issue_iid" in created && created.gitlab_issue_iid
          ? { gitlab_issue_iid: created.gitlab_issue_iid }
          : {}),
        ...(created && "github_issue_number" in created && created.github_issue_number
          ? { github_issue_number: created.github_issue_number }
          : {}),
        receipt:
          receipt &&
          typeof receipt === "object" &&
          ("sealed_issue" in receipt || "sealed_record" in receipt)
            ? Object.fromEntries(
                Object.entries(receipt).filter(
                  ([key]) => key !== "sealed_issue" && key !== "sealed_record"
                )
              )
            : receipt,
        replayed: outcome.replayed,
        ...(outcome.replayed || requestedSelection?.recordMapping
          ? {
              response_available: false,
              ...(!outcome.replayed && comparison ? { response_comparison: comparison } : {})
            }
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
