import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  CapabilityProfileSchema,
  ConfirmationRequestSchema,
  PermissionContractSchema,
  PolicyDecisionTraceEventSchema,
  PolicyIntentSchema,
  PolicyRecoveryRequiredOperationSchema,
  PolicyVerdictSchema,
  createCapabilityProfile,
  hasUniqueCapabilityOverrideIds,
  requiresStepUp,
  verdictForModes,
  type AutonomyLevel,
  type CapabilityOverride,
  type CapabilityProfile,
  type ConfirmationRequest,
  type ConfirmationStatus,
  type PermissionContract,
  type PolicyDecisionTraceEvent,
  type PolicyIntent,
  type PolicyRecoveryRequiredOperation,
  type PolicyVerdict,
  type ToolOperationStatus
} from "@cosmora/contracts";
import { evaluatePolicy } from "@cosmora/policy-engine";
import { Value } from "typebox/value";
import type { TSchema } from "typebox";

type SqlRow = Record<string, unknown>;

export interface StoredPolicyOperation {
  operation_id: string;
  project_id: string;
  actor_id: string;
  idempotency_key: string;
  status: ToolOperationStatus;
  intent: PolicyIntent;
  verdict: PolicyVerdict;
  confirmation_id: string | null;
  result: unknown;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

export type ConfirmationDecisionResult =
  | { status: "APPROVED"; confirmation: ConfirmationRequest; permission: PermissionContract }
  | { status: "REJECTED"; confirmation: ConfirmationRequest }
  | {
      status: "NOT_FOUND" | "NONCE_MISMATCH" | "ALREADY_DECIDED" | "EXPIRED" | "STEP_UP_REQUIRED";
    };

export type ReservationResult =
  | { status: "RESERVED"; operation: StoredPolicyOperation }
  | { status: "REPLAY"; operation: StoredPolicyOperation }
  | { status: "BLOCKED" | "RECOVERY_REQUIRED"; operation: StoredPolicyOperation }
  | { status: "PERMISSION_EXHAUSTED" | "AUTHORITY_CHANGED" };

export interface ReservationAuthoritySnapshot {
  profileVersion: number;
  appliedOverrideIds: readonly string[];
  activeConditionIds?: readonly string[];
}

export class PolicyStoreConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyStoreConflictError";
  }
}

const nowIso = (): string => new Date().toISOString();
const json = (value: unknown): string => JSON.stringify(value);

const hasExactCapabilityBindings = (intent: PolicyIntent, verdict: PolicyVerdict): boolean => {
  const expected = [...intent.capability_ids].sort();
  const evaluated = verdict.evaluated_capabilities.map((grant) => grant.capability_id).sort();
  return (
    evaluated.length === expected.length &&
    evaluated.every((capabilityId, index) => capabilityId === expected[index])
  );
};

const isVerdictKindConsistent = (verdict: PolicyVerdict): boolean =>
  verdict.verdict === "PAUSE" ||
  verdictForModes(verdict.evaluated_capabilities.map((grant) => grant.mode)) === verdict.verdict;

const hasSameAuthorityDecision = (left: PolicyVerdict, right: PolicyVerdict): boolean =>
  left.verdict === right.verdict &&
  json(left.evaluated_capabilities) === json(right.evaluated_capabilities) &&
  json(left.permission_ids) === json(right.permission_ids) &&
  left.policy_version === right.policy_version;

const isDecisionTimestampValid = (verdict: PolicyVerdict, timestamp: string): boolean => {
  const evaluatedAt = Date.parse(verdict.evaluated_at);
  const recordedAt = Date.parse(timestamp);
  return Number.isFinite(evaluatedAt) && Number.isFinite(recordedAt) && recordedAt >= evaluatedAt;
};

const coversObjects = (
  allowedObjectIds: readonly string[],
  requestedObjectIds: readonly string[]
): boolean =>
  allowedObjectIds.length === 0 ||
  requestedObjectIds.every((objectId) => allowedObjectIds.includes(objectId));

const appliedOverrideIdsForReservation = (
  profile: CapabilityProfile,
  intent: PolicyIntent,
  evaluatedAt: string
): string[] => {
  const now = Date.parse(evaluatedAt);
  if (!Number.isFinite(now)) return [];
  return intent.capability_ids.flatMap((capabilityId) => {
    const matches = profile.overrides.filter(
      (override) =>
        override.capability_id === capabilityId &&
        override.purpose === intent.purpose &&
        (override.remaining_uses === null || override.remaining_uses > 0) &&
        (override.valid_until === null || Date.parse(override.valid_until) >= now) &&
        coversObjects(override.object_ids, intent.object_ids)
    );
    const applied = matches.length === 1 ? matches[0] : undefined;
    return applied ? [applied.override_id] : [];
  });
};

const parseChecked = <T>(schema: TSchema, source: unknown): T => {
  if (typeof source !== "string") throw new Error("Stored policy JSON is not text");
  const value: unknown = JSON.parse(source);
  if (!Value.Check(schema, value)) throw new Error("Stored policy JSON failed validation");
  return value as T;
};

const asOperation = (row: SqlRow): StoredPolicyOperation => ({
  operation_id: String(row.operation_id),
  project_id: String(row.project_id),
  actor_id: String(row.actor_id),
  idempotency_key: String(row.idempotency_key),
  status: row.status as ToolOperationStatus,
  intent: parseChecked<PolicyIntent>(PolicyIntentSchema, row.intent_json),
  verdict: parseChecked<PolicyVerdict>(PolicyVerdictSchema, row.verdict_json),
  confirmation_id: typeof row.confirmation_id === "string" ? row.confirmation_id : null,
  result: typeof row.result_json === "string" ? JSON.parse(row.result_json) : null,
  error_code: typeof row.error_code === "string" ? row.error_code : null,
  created_at: String(row.created_at),
  updated_at: String(row.updated_at)
});

const decisionTraceFromRow = (row: SqlRow): PolicyDecisionTraceEvent => {
  const intent = parseChecked<PolicyIntent>(PolicyIntentSchema, row.intent_json);
  const verdict = parseChecked<PolicyVerdict>(PolicyVerdictSchema, row.verdict_json);
  const projectId = String(row.project_id);
  const operationId = String(row.operation_id);
  if (
    intent.project_id !== projectId ||
    intent.operation_id !== operationId ||
    verdict.operation_id !== operationId ||
    verdict.verdict !== String(row.verdict)
  ) {
    throw new Error("Stored policy decision bindings failed validation");
  }
  const event: PolicyDecisionTraceEvent = {
    decision_id: String(row.decision_id),
    operation_id: operationId,
    project_id: projectId,
    actor_id: intent.actor_id,
    verdict: verdict.verdict,
    capability_ids: [...intent.capability_ids],
    object_ids: [...intent.object_ids],
    reasons: [...verdict.reasons],
    policy_version: verdict.policy_version,
    evaluated_at: verdict.evaluated_at,
    created_at: String(row.created_at)
  };
  if (!Value.Check(PolicyDecisionTraceEventSchema, event)) {
    throw new Error("Stored policy decision trace failed validation");
  }
  return event;
};

const recoveryRequiredFromRow = (row: SqlRow): PolicyRecoveryRequiredOperation => {
  const intent = parseChecked<PolicyIntent>(PolicyIntentSchema, row.intent_json);
  const verdict = parseChecked<PolicyVerdict>(PolicyVerdictSchema, row.verdict_json);
  const projectId = String(row.project_id);
  const operationId = String(row.operation_id);
  if (
    intent.project_id !== projectId ||
    intent.operation_id !== operationId ||
    verdict.operation_id !== operationId ||
    row.status !== "RESERVED"
  ) {
    throw new Error("Stored recovery-required operation bindings failed validation");
  }
  const operation: PolicyRecoveryRequiredOperation = {
    operation_id: operationId,
    project_id: projectId,
    actor_id: intent.actor_id,
    recovery_status: "RECOVERY_REQUIRED",
    capability_ids: [...intent.capability_ids],
    object_ids: [...intent.object_ids],
    reasons: [...verdict.reasons],
    policy_version: verdict.policy_version,
    reserved_at: String(row.updated_at)
  };
  if (!Value.Check(PolicyRecoveryRequiredOperationSchema, operation)) {
    throw new Error("Stored recovery-required operation failed validation");
  }
  return operation;
};

const confirmationFromRow = (row: SqlRow): ConfirmationRequest =>
  parseChecked<ConfirmationRequest>(
    ConfirmationRequestSchema,
    json({
      confirmation_id: row.confirmation_id,
      project_id: row.project_id,
      operation_id: row.operation_id,
      actor_id: row.actor_id,
      intent: parseChecked<PolicyIntent>(PolicyIntentSchema, row.intent_json),
      verdict: parseChecked<PolicyVerdict>(PolicyVerdictSchema, row.verdict_json),
      status: row.status,
      challenge_nonce: row.challenge_nonce,
      requires_step_up: Boolean(row.requires_step_up),
      requested_at: row.requested_at,
      expires_at: row.expires_at,
      decided_at: row.decided_at ?? null,
      decided_by: row.decided_by ?? null,
      decision_reason: row.decision_reason ?? null
    })
  );

const deniedConfirmationVerdict = (
  confirmation: ConfirmationRequest,
  evaluatedAt: string,
  reason: string
): PolicyVerdict => ({
  ...confirmation.verdict,
  verdict: "DENY",
  permission_ids: [],
  reasons: [...confirmation.verdict.reasons, reason],
  evaluated_at: evaluatedAt
});

export class PolicyStore {
  readonly #sqlite: DatabaseSync;

  constructor(sqlite: DatabaseSync) {
    this.#sqlite = sqlite;
  }

  #get(statement: StatementSync, ...values: Array<string | number>): SqlRow | undefined {
    return statement.get(...values);
  }

  #transaction<T>(operation: () => T): T {
    this.#sqlite.exec("BEGIN IMMEDIATE;");
    try {
      const result = operation();
      this.#sqlite.exec("COMMIT;");
      return result;
    } catch (error) {
      this.#sqlite.exec("ROLLBACK;");
      throw error;
    }
  }

  getMcpConnection(projectId: string, ownerId: string) {
    return this.#get(
      this.#sqlite.prepare(
        "SELECT enabled,generation FROM kosmora_mcp_connection_state WHERE project_id=? AND owner_id=?"
      ),
      projectId,
      ownerId
    ) as { enabled: number; generation: number } | undefined;
  }

  setMcpConnection(projectId: string, ownerId: string, enabled: boolean) {
    this.#sqlite
      .prepare(
        `INSERT INTO kosmora_mcp_connection_state(project_id,owner_id,generation,enabled)
       VALUES(?,?,1,?) ON CONFLICT(project_id,owner_id) DO UPDATE SET
       enabled=excluded.enabled,generation=generation+1 WHERE enabled<>excluded.enabled`
      )
      .run(projectId, ownerId, enabled ? 1 : 0);
  }

  getProfile(projectId: string): CapabilityProfile | null {
    const row = this.#get(
      this.#sqlite.prepare("SELECT profile_json FROM autonomy_profiles WHERE project_id = ?"),
      projectId
    );
    return row ? parseChecked<CapabilityProfile>(CapabilityProfileSchema, row.profile_json) : null;
  }

  ensureProfile(projectId: string, issuedAt = nowIso()): CapabilityProfile | null {
    const existing = this.getProfile(projectId);
    if (existing) return existing;
    const project = this.#get(
      this.#sqlite.prepare("SELECT id FROM projects WHERE id = ?"),
      projectId
    );
    if (!project) return null;
    const profile = createCapabilityProfile({
      profileId: randomUUID(),
      projectId,
      baseLevel: "A0",
      version: 1,
      issuedAt
    });
    this.#sqlite
      .prepare(
        `INSERT OR IGNORE INTO autonomy_profiles
          (project_id, profile_id, base_level, version, profile_json, issued_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        profile.project_id,
        profile.profile_id,
        profile.base_level,
        profile.version,
        json(profile),
        profile.issued_at,
        issuedAt
      );
    return this.getProfile(projectId);
  }

  updateProfile(input: {
    projectId: string;
    baseLevel: AutonomyLevel;
    overrides: CapabilityOverride[];
    expectedVersion: number;
    issuedAt?: string;
  }): CapabilityProfile | null {
    const current = this.getProfile(input.projectId);
    if (
      !current ||
      current.version !== input.expectedVersion ||
      !hasUniqueCapabilityOverrideIds(input.overrides)
    ) {
      return null;
    }
    const issuedAt = input.issuedAt ?? nowIso();
    const next = createCapabilityProfile({
      profileId: current.profile_id,
      projectId: current.project_id,
      baseLevel: input.baseLevel,
      overrides: input.overrides,
      version: current.version + 1,
      issuedAt
    });
    const result = this.#sqlite
      .prepare(
        `UPDATE autonomy_profiles
         SET base_level = ?, version = ?, profile_json = ?, issued_at = ?, updated_at = ?
         WHERE project_id = ? AND version = ?`
      )
      .run(
        next.base_level,
        next.version,
        json(next),
        next.issued_at,
        issuedAt,
        input.projectId,
        input.expectedVersion
      );
    return result.changes === 1 ? next : null;
  }

  listActivePermissions(
    projectId: string,
    subjectId: string,
    evaluatedAt: string,
    operationId?: string
  ): PermissionContract[] {
    this.#sqlite
      .prepare(
        `UPDATE permission_contracts
         SET state = 'EXPIRED', updated_at = ?
         WHERE project_id = ? AND state = 'ACTIVE' AND valid_until IS NOT NULL AND valid_until < ?`
      )
      .run(evaluatedAt, projectId, evaluatedAt);
    return (
      this.#sqlite
        .prepare(
          `SELECT pc.contract_json FROM permission_contracts pc
           LEFT JOIN confirmation_requests cr ON cr.confirmation_id = pc.confirmation_id
           WHERE pc.project_id = ? AND pc.subject_id = ? AND pc.state = 'ACTIVE'
             AND pc.valid_from <= ? AND (pc.valid_until IS NULL OR pc.valid_until >= ?)
             AND (pc.operations_limit IS NULL OR pc.operations_used < pc.operations_limit)
             AND (? IS NULL OR pc.confirmation_id IS NULL OR cr.operation_id = ?)`
        )
        .all(
          projectId,
          subjectId,
          evaluatedAt,
          evaluatedAt,
          operationId ?? null,
          operationId ?? null
        ) as unknown as SqlRow[]
    ).map((row) => parseChecked<PermissionContract>(PermissionContractSchema, row.contract_json));
  }

  getOperation(projectId: string, idempotencyKey: string): StoredPolicyOperation | null {
    const row = this.#get(
      this.#sqlite.prepare(
        `SELECT operation_id, project_id, actor_id, idempotency_key, status, intent_json,
          verdict_json, confirmation_id, result_json, error_code, created_at, updated_at
         FROM policy_operations WHERE project_id = ? AND idempotency_key = ?`
      ),
      projectId,
      idempotencyKey
    );
    return row ? asOperation(row) : null;
  }

  getMcpSaveOperation(
    projectId: string,
    actorId: string,
    requestId: string
  ): StoredPolicyOperation | "AMBIGUOUS" | null {
    const suffix = ":save:" + requestId;
    const rows = this.#sqlite
      .prepare(
        `SELECT operation_id, project_id, actor_id, idempotency_key, status, intent_json,
          verdict_json, confirmation_id, result_json, error_code, created_at, updated_at
         FROM policy_operations
         WHERE project_id = ? AND actor_id = ?
           AND idempotency_key GLOB 'mcp:*:save:*'
           AND substr(idempotency_key, -length(?)) = ?
         LIMIT 2`
      )
      .all(projectId, actorId, suffix, suffix) as unknown as SqlRow[];
    // A request ID reused across configuration revisions does not identify one receipt.
    if (rows.length > 1) return "AMBIGUOUS";
    return rows[0] ? asOperation(rows[0]) : null;
  }

  listMcpImportOperations(
    projectId: string,
    before?: string
  ): { operations: StoredPolicyOperation[]; nextCursor?: string } {
    const receipt = `status = 'SUCCEEDED' AND idempotency_key GLOB 'mcp:*:save:*'
      AND json_type(result_json, '$.imported_document') = 'object'`;
    const rows = this.#sqlite
      .prepare(
        `SELECT operation_id, project_id, actor_id, idempotency_key, status, intent_json,
          verdict_json, confirmation_id, result_json, error_code, created_at, updated_at
         FROM policy_operations
         WHERE project_id = ? AND ${receipt}
           AND (? IS NULL OR (updated_at, rowid) < (
             SELECT updated_at, rowid FROM policy_operations
             WHERE project_id = ? AND operation_id = ? AND ${receipt}
           ))
         ORDER BY updated_at DESC, rowid DESC LIMIT 21`
      )
      .all(projectId, before ?? null, projectId, before ?? null) as unknown as SqlRow[];
    const operations = rows.slice(0, 20).map(asOperation);
    const nextCursor =
      rows.length > operations.length ? operations.at(-1)?.operation_id : undefined;
    return { operations, ...(nextCursor ? { nextCursor } : {}) };
  }

  listDecisionTrace(projectId: string, limit = 50): PolicyDecisionTraceEvent[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError("Policy Decision Trace limit must be an integer between 1 and 100");
    }
    const rows = this.#sqlite
      .prepare(
        `SELECT decision_id, operation_id, project_id, verdict, intent_json, verdict_json,
          created_at
         FROM policy_decisions
         WHERE project_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT ?`
      )
      .all(projectId, limit) as unknown as SqlRow[];
    return rows.map(decisionTraceFromRow);
  }

  listRecoveryRequired(projectId: string, limit = 50): PolicyRecoveryRequiredOperation[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError("Recovery-required limit must be an integer between 1 and 100");
    }
    const rows = this.#sqlite
      .prepare(
        `SELECT operation_id, project_id, status, intent_json, verdict_json, updated_at
         FROM policy_operations
         WHERE project_id = ? AND status = 'RESERVED'
         ORDER BY updated_at DESC, rowid DESC LIMIT ?`
      )
      .all(projectId, limit) as unknown as SqlRow[];
    return rows.map(recoveryRequiredFromRow);
  }

  #assertSameIntent(existing: StoredPolicyOperation, intent: PolicyIntent): void {
    if (json(existing.intent) !== json(intent)) {
      throw new PolicyStoreConflictError("Idempotency key is already bound to another intent");
    }
  }

  #assertDecisionBindings(
    intent: PolicyIntent,
    verdict: PolicyVerdict,
    expectedVerdict: PolicyVerdict["verdict"],
    timestamp: string
  ): void {
    if (
      !Value.Check(PolicyIntentSchema, intent) ||
      !Value.Check(PolicyVerdictSchema, verdict) ||
      verdict.operation_id !== intent.operation_id ||
      verdict.verdict !== expectedVerdict ||
      !hasExactCapabilityBindings(intent, verdict) ||
      !isVerdictKindConsistent(verdict) ||
      !isDecisionTimestampValid(verdict, timestamp)
    ) {
      throw new PolicyStoreConflictError("Policy verdict is not bound to the exact intent");
    }
  }

  #recordDecision(intent: PolicyIntent, verdict: PolicyVerdict, timestamp: string): void {
    this.#sqlite
      .prepare(
        `INSERT INTO policy_decisions
          (decision_id, operation_id, project_id, verdict, intent_json, verdict_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        intent.operation_id,
        intent.project_id,
        verdict.verdict,
        json(intent),
        json(verdict),
        timestamp
      );
  }

  // Called inside BEGIN IMMEDIATE so mutually exclusive requests cannot both
  // pass a preflight in different tabs (or processes) and then both commit.
  #requireAbsent(projectId: string, key?: string) {
    if (key !== undefined && this.getOperation(projectId, key))
      throw new PolicyStoreConflictError("A conflicting operation already exists.");
  }

  createConfirmation(
    intent: PolicyIntent,
    verdict: PolicyVerdict,
    requestedAt: string,
    ttlMs = 15 * 60 * 1_000,
    requireAbsentKey?: string
  ): ConfirmationRequest {
    this.#assertDecisionBindings(intent, verdict, "NEEDS_CONFIRMATION", requestedAt);
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) {
      throw new RangeError("Confirmation TTL must be a positive safe integer");
    }
    return this.#transaction(() => {
      this.#requireAbsent(intent.project_id, requireAbsentKey);
      const existing = this.getOperation(intent.project_id, intent.idempotency_key);
      if (existing) {
        this.#assertSameIntent(existing, intent);
        if (!existing.confirmation_id) {
          throw new PolicyStoreConflictError("Existing operation has no confirmation request");
        }
        const confirmation = this.getConfirmation(existing.confirmation_id);
        if (!confirmation) throw new Error("Confirmation record is missing");
        return confirmation;
      }
      const confirmationId = randomUUID();
      const expiresAt = new Date(Date.parse(requestedAt) + ttlMs).toISOString();
      const challengeNonce = randomBytes(24).toString("base64url");
      this.#sqlite
        .prepare(
          `INSERT INTO confirmation_requests
            (confirmation_id, project_id, operation_id, actor_id, status, intent_json, verdict_json,
             challenge_nonce, requires_step_up, requested_at, expires_at)
           VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          confirmationId,
          intent.project_id,
          intent.operation_id,
          intent.actor_id,
          json(intent),
          json(verdict),
          challengeNonce,
          requiresStepUp(intent.capability_ids) ? 1 : 0,
          requestedAt,
          expiresAt
        );
      this.#sqlite
        .prepare(
          `INSERT INTO policy_operations
            (operation_id, project_id, actor_id, idempotency_key, status, intent_json, verdict_json,
             confirmation_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'WAITING_CONFIRMATION', ?, ?, ?, ?, ?)`
        )
        .run(
          intent.operation_id,
          intent.project_id,
          intent.actor_id,
          intent.idempotency_key,
          json(intent),
          json(verdict),
          confirmationId,
          requestedAt,
          requestedAt
        );
      this.#recordDecision(intent, verdict, requestedAt);
      const confirmation = this.getConfirmation(confirmationId);
      if (!confirmation) throw new Error("Failed to create confirmation");
      return confirmation;
    });
  }

  getConfirmation(confirmationId: string): ConfirmationRequest | null {
    const row = this.#get(
      this.#sqlite.prepare(
        `SELECT confirmation_id, project_id, operation_id, actor_id, status, intent_json,
          verdict_json, challenge_nonce, requires_step_up, requested_at, expires_at,
          decided_at, decided_by, decision_reason
         FROM confirmation_requests WHERE confirmation_id = ?`
      ),
      confirmationId
    );
    return row ? confirmationFromRow(row) : null;
  }

  listConfirmations(
    projectId: string,
    status?: ConfirmationStatus,
    evaluatedAt = nowIso()
  ): ConfirmationRequest[] {
    this.#transaction(() => {
      const expired = (
        this.#sqlite
          .prepare(
            `SELECT confirmation_id, project_id, operation_id, actor_id, status, intent_json,
              verdict_json, challenge_nonce, requires_step_up, requested_at, expires_at,
              decided_at, decided_by, decision_reason
             FROM confirmation_requests
             WHERE project_id = ? AND status = 'PENDING' AND expires_at < ?`
          )
          .all(projectId, evaluatedAt) as unknown as SqlRow[]
      ).map(confirmationFromRow);
      for (const confirmation of expired) {
        const denied = deniedConfirmationVerdict(
          confirmation,
          evaluatedAt,
          "Confirmation expired before approval."
        );
        this.#sqlite
          .prepare(
            `UPDATE policy_operations SET status = 'DENIED', verdict_json = ?, updated_at = ?
             WHERE operation_id = ?`
          )
          .run(json(denied), evaluatedAt, confirmation.operation_id);
        this.#sqlite
          .prepare(
            `UPDATE confirmation_requests SET status = 'EXPIRED', decided_at = ?
             WHERE confirmation_id = ?`
          )
          .run(evaluatedAt, confirmation.confirmation_id);
        this.#recordDecision(confirmation.intent, denied, evaluatedAt);
      }
    });
    const statement = status
      ? this.#sqlite.prepare(
          `SELECT confirmation_id, project_id, operation_id, actor_id, status, intent_json,
            verdict_json, challenge_nonce, requires_step_up, requested_at, expires_at,
            decided_at, decided_by, decision_reason
           FROM confirmation_requests WHERE project_id = ? AND status = ? ORDER BY requested_at DESC`
        )
      : this.#sqlite.prepare(
          `SELECT confirmation_id, project_id, operation_id, actor_id, status, intent_json,
            verdict_json, challenge_nonce, requires_step_up, requested_at, expires_at,
            decided_at, decided_by, decision_reason
           FROM confirmation_requests WHERE project_id = ? ORDER BY requested_at DESC`
        );
    const rows = status
      ? (statement.all(projectId, status) as unknown as SqlRow[])
      : (statement.all(projectId) as unknown as SqlRow[]);
    return rows.map(confirmationFromRow);
  }

  decideConfirmation(input: {
    confirmationId: string;
    challengeNonce: string;
    decision: "approve" | "reject";
    decidedBy: string;
    approvalMethod: "session" | "step_up";
    reason?: string;
    decidedAt?: string;
  }): ConfirmationDecisionResult {
    return this.#transaction(() => {
      const confirmation = this.getConfirmation(input.confirmationId);
      if (!confirmation) return { status: "NOT_FOUND" };
      if (confirmation.challenge_nonce !== input.challengeNonce)
        return { status: "NONCE_MISMATCH" };
      if (confirmation.status !== "PENDING") return { status: "ALREADY_DECIDED" };
      const decidedAt = input.decidedAt ?? nowIso();
      const decidedTime = Date.parse(decidedAt);
      const requestedTime = Date.parse(confirmation.requested_at);
      const expiresTime = Date.parse(confirmation.expires_at);
      if (
        !Number.isFinite(decidedTime) ||
        !Number.isFinite(requestedTime) ||
        !Number.isFinite(expiresTime) ||
        decidedTime < requestedTime
      ) {
        throw new PolicyStoreConflictError(
          "Confirmation decision timestamp is invalid or predates the request"
        );
      }
      if (expiresTime < decidedTime) {
        const denied = deniedConfirmationVerdict(
          confirmation,
          decidedAt,
          "Confirmation expired before approval."
        );
        this.#sqlite
          .prepare(
            "UPDATE confirmation_requests SET status = 'EXPIRED', decided_at = ? WHERE confirmation_id = ?"
          )
          .run(decidedAt, input.confirmationId);
        this.#sqlite
          .prepare(
            `UPDATE policy_operations SET status = 'DENIED', verdict_json = ?, updated_at = ?
             WHERE operation_id = ?`
          )
          .run(json(denied), decidedAt, confirmation.operation_id);
        this.#recordDecision(confirmation.intent, denied, decidedAt);
        return { status: "EXPIRED" };
      }
      if (
        input.decision === "approve" &&
        confirmation.requires_step_up &&
        input.approvalMethod !== "step_up"
      ) {
        return { status: "STEP_UP_REQUIRED" };
      }
      if (input.decision === "reject") {
        const denied = deniedConfirmationVerdict(
          confirmation,
          decidedAt,
          "Confirmation was rejected by the owner."
        );
        this.#sqlite
          .prepare(
            `UPDATE confirmation_requests SET status = 'REJECTED', decided_at = ?, decided_by = ?,
              decision_reason = ? WHERE confirmation_id = ?`
          )
          .run(
            decidedAt,
            input.decidedBy,
            input.reason ?? "Rejected by owner",
            input.confirmationId
          );
        this.#sqlite
          .prepare(
            `UPDATE policy_operations SET status = 'DENIED', verdict_json = ?, updated_at = ?
             WHERE operation_id = ?`
          )
          .run(json(denied), decidedAt, confirmation.operation_id);
        this.#recordDecision(confirmation.intent, denied, decidedAt);
        const rejected = this.getConfirmation(input.confirmationId);
        if (!rejected) throw new Error("Rejected confirmation disappeared");
        return { status: "REJECTED", confirmation: rejected };
      }

      const permission: PermissionContract = {
        permission_id: randomUUID(),
        version: 1,
        project_id: confirmation.project_id,
        subject_id: confirmation.actor_id,
        organizational_role: "account_owner",
        state: "ACTIVE",
        capabilities: confirmation.verdict.evaluated_capabilities
          .filter((grant) => grant.mode === "CONFIRM")
          .map((grant) => ({
            capability_id: grant.capability_id,
            mode: "AUTONOMOUS",
            scope: confirmation.intent.object_ids,
            conditions: ["owner_confirmed_operation"]
          })),
        purpose: confirmation.intent.purpose,
        object_ids: confirmation.intent.object_ids,
        valid_from: decidedAt,
        valid_until: confirmation.expires_at,
        limits: { money_minor: null, tokens: null, operations: 1, delegation_depth: 0 },
        parent_permission_id: null,
        approval: {
          approver_id: input.decidedBy,
          method: input.approvalMethod,
          terms_version: "policy-1.1.0",
          nonce: input.challengeNonce,
          approved_at: decidedAt
        }
      };
      if (!Value.Check(PermissionContractSchema, permission)) {
        throw new Error("Generated permission contract failed validation");
      }
      this.#sqlite
        .prepare(
          `INSERT INTO permission_contracts
            (permission_id, project_id, subject_id, confirmation_id, state, valid_from, valid_until,
             operations_limit, operations_used, contract_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, 1, 0, ?, ?, ?)`
        )
        .run(
          permission.permission_id,
          permission.project_id,
          permission.subject_id,
          confirmation.confirmation_id,
          permission.valid_from,
          permission.valid_until,
          json(permission),
          decidedAt,
          decidedAt
        );
      this.#sqlite
        .prepare(
          `UPDATE confirmation_requests SET status = 'APPROVED', decided_at = ?, decided_by = ?,
            decision_reason = ? WHERE confirmation_id = ?`
        )
        .run(decidedAt, input.decidedBy, input.reason ?? "Approved by owner", input.confirmationId);
      this.#sqlite
        .prepare(
          "UPDATE policy_operations SET status = 'READY', updated_at = ? WHERE operation_id = ?"
        )
        .run(decidedAt, confirmation.operation_id);
      const approved = this.getConfirmation(input.confirmationId);
      if (!approved) throw new Error("Approved confirmation disappeared");
      return { status: "APPROVED", confirmation: approved, permission };
    });
  }

  recordBlocked(
    intent: PolicyIntent,
    verdict: PolicyVerdict,
    status: "DENIED" | "PAUSED",
    timestamp = nowIso(),
    requireAbsentKey?: string
  ): StoredPolicyOperation {
    this.#assertDecisionBindings(
      intent,
      verdict,
      status === "DENIED" ? "DENY" : "PAUSE",
      timestamp
    );
    return this.#transaction(() => {
      this.#requireAbsent(intent.project_id, requireAbsentKey);
      const existing = this.getOperation(intent.project_id, intent.idempotency_key);
      if (existing) {
        this.#assertSameIntent(existing, intent);
        return existing;
      }
      this.#sqlite
        .prepare(
          `INSERT INTO policy_operations
            (operation_id, project_id, actor_id, idempotency_key, status, intent_json, verdict_json,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          intent.operation_id,
          intent.project_id,
          intent.actor_id,
          intent.idempotency_key,
          status,
          json(intent),
          json(verdict),
          timestamp,
          timestamp
        );
      this.#recordDecision(intent, verdict, timestamp);
      const operation = this.getOperation(intent.project_id, intent.idempotency_key);
      if (!operation) throw new Error("Failed to record blocked operation");
      return operation;
    });
  }

  reserveAllowed(
    intent: PolicyIntent,
    verdict: PolicyVerdict,
    authority: ReservationAuthoritySnapshot,
    timestamp = nowIso()
  ): ReservationResult {
    return this.#transaction(() => {
      if (
        !Value.Check(PolicyIntentSchema, intent) ||
        !Value.Check(PolicyVerdictSchema, verdict) ||
        verdict.operation_id !== intent.operation_id ||
        !hasExactCapabilityBindings(intent, verdict) ||
        !isVerdictKindConsistent(verdict)
      ) {
        return { status: "AUTHORITY_CHANGED" };
      }
      const existing = this.getOperation(intent.project_id, intent.idempotency_key);
      if (existing) {
        this.#assertSameIntent(existing, intent);
        if (existing.status === "SUCCEEDED") return { status: "REPLAY", operation: existing };
        if (existing.status === "RESERVED") {
          return { status: "RECOVERY_REQUIRED", operation: existing };
        }
        if (existing.status !== "READY") return { status: "BLOCKED", operation: existing };
      }

      if (verdict.verdict !== "ALLOW" && verdict.verdict !== "ALLOW_WITH_LIMITS") {
        return { status: "AUTHORITY_CHANGED" };
      }
      const profile = this.getProfile(intent.project_id);
      const reservationTime = Date.parse(timestamp);
      const evaluatedTime = Date.parse(verdict.evaluated_at);
      const profileIssuedTime = profile ? Date.parse(profile.issued_at) : Number.NaN;
      if (
        !profile ||
        verdict.operation_id !== intent.operation_id ||
        !Number.isFinite(reservationTime) ||
        !Number.isFinite(evaluatedTime) ||
        !Number.isFinite(profileIssuedTime) ||
        reservationTime < evaluatedTime ||
        reservationTime < profileIssuedTime ||
        !Number.isInteger(authority.profileVersion) ||
        authority.profileVersion < 1 ||
        profile.version !== authority.profileVersion
      ) {
        return { status: "AUTHORITY_CHANGED" };
      }
      const suppliedOverrideIds = [...new Set(authority.appliedOverrideIds)].sort();
      const expectedOverrideIds = appliedOverrideIdsForReservation(
        profile,
        intent,
        timestamp
      ).sort();
      if (
        suppliedOverrideIds.length !== authority.appliedOverrideIds.length ||
        json(suppliedOverrideIds) !== json(expectedOverrideIds)
      ) {
        return { status: "AUTHORITY_CHANGED" };
      }
      const appliedOverrides = suppliedOverrideIds.map((overrideId) =>
        profile.overrides.find((override) => override.override_id === overrideId)
      );
      if (
        appliedOverrides.some((override) => {
          if (!override) return true;
          const evaluatedMode = verdict.evaluated_capabilities.find(
            (grant) => grant.capability_id === override.capability_id
          )?.mode;
          return !(
            evaluatedMode === override.mode ||
            (override.mode === "CONFIRM" &&
              (evaluatedMode === "SCOPED" ||
                evaluatedMode === "AUTONOMOUS" ||
                evaluatedMode === "FULL"))
          );
        })
      ) {
        return { status: "AUTHORITY_CHANGED" };
      }
      const finiteOverrideIds = new Set(
        appliedOverrides.flatMap((override) =>
          override === undefined || override.remaining_uses === null ? [] : [override.override_id]
        )
      );
      const nextProfile: CapabilityProfile | null =
        finiteOverrideIds.size === 0
          ? null
          : {
              ...profile,
              overrides: profile.overrides.flatMap((override): CapabilityOverride[] => {
                if (
                  !finiteOverrideIds.has(override.override_id) ||
                  override.remaining_uses === null
                ) {
                  return [override];
                }
                return override.remaining_uses === 1
                  ? []
                  : [{ ...override, remaining_uses: override.remaining_uses - 1 }];
              }),
              version: profile.version + 1,
              issued_at: timestamp
            };
      if (nextProfile && !Value.Check(CapabilityProfileSchema, nextProfile)) {
        throw new Error("Consumed capability profile failed validation");
      }

      const activePermissionContracts = this.listActivePermissions(
        intent.project_id,
        intent.actor_id,
        timestamp,
        intent.operation_id
      );
      for (const permissionId of verdict.permission_ids) {
        const contract = activePermissionContracts.find(
          (candidate) => candidate.permission_id === permissionId
        );
        if (!contract) return { status: "PERMISSION_EXHAUSTED" };
        if (
          contract.project_id !== intent.project_id ||
          contract.subject_id !== intent.actor_id ||
          contract.purpose !== intent.purpose ||
          !coversObjects(contract.object_ids, intent.object_ids) ||
          !contract.capabilities.some(
            (grant) =>
              intent.capability_ids.includes(grant.capability_id) &&
              coversObjects(grant.scope, intent.object_ids)
          )
        ) {
          return { status: "AUTHORITY_CHANGED" };
        }
      }

      const activeConditionIds = [...new Set(authority.activeConditionIds ?? [])].sort();
      if (activeConditionIds.length !== (authority.activeConditionIds ?? []).length) {
        return { status: "AUTHORITY_CHANGED" };
      }
      const authoritativeVerdict = evaluatePolicy(
        { intent, profile, permissionContracts: activePermissionContracts },
        { evaluatedAt: timestamp, activeConditionIds }
      );
      if (!hasSameAuthorityDecision(verdict, authoritativeVerdict)) {
        return { status: "AUTHORITY_CHANGED" };
      }

      if (nextProfile) {
        const result = this.#sqlite
          .prepare(
            `UPDATE autonomy_profiles
             SET version = ?, profile_json = ?, issued_at = ?, updated_at = ?
             WHERE project_id = ? AND version = ?`
          )
          .run(
            nextProfile.version,
            json(nextProfile),
            nextProfile.issued_at,
            timestamp,
            intent.project_id,
            profile.version
          );
        if (result.changes !== 1) {
          throw new Error("Capability profile changed during an atomic reservation");
        }
      }

      for (const permissionId of verdict.permission_ids) {
        const result = this.#sqlite
          .prepare(
            `UPDATE permission_contracts
             SET operations_used = operations_used + 1,
                 state = CASE
                   WHEN operations_limit IS NOT NULL AND operations_used + 1 >= operations_limit
                     THEN 'CONSUMED'
                   ELSE state
                 END,
                 updated_at = ?
             WHERE permission_id = ? AND state = 'ACTIVE'
               AND project_id = ? AND subject_id = ?
               AND valid_from <= ? AND (valid_until IS NULL OR valid_until >= ?)
               AND (operations_limit IS NULL OR operations_used < operations_limit)`
          )
          .run(timestamp, permissionId, intent.project_id, intent.actor_id, timestamp, timestamp);
        if (result.changes !== 1)
          throw new Error("Permission changed during an atomic reservation");
        this.#sqlite
          .prepare(
            `UPDATE confirmation_requests SET status = 'CONSUMED'
             WHERE status = 'APPROVED' AND confirmation_id = (
               SELECT confirmation_id FROM permission_contracts WHERE permission_id = ?
             )`
          )
          .run(permissionId);
      }

      if (existing) {
        this.#sqlite
          .prepare(
            "UPDATE policy_operations SET status = 'RESERVED', verdict_json = ?, updated_at = ? WHERE operation_id = ?"
          )
          .run(json(verdict), timestamp, existing.operation_id);
      } else {
        this.#sqlite
          .prepare(
            `INSERT INTO policy_operations
              (operation_id, project_id, actor_id, idempotency_key, status, intent_json, verdict_json,
               created_at, updated_at)
             VALUES (?, ?, ?, ?, 'RESERVED', ?, ?, ?, ?)`
          )
          .run(
            intent.operation_id,
            intent.project_id,
            intent.actor_id,
            intent.idempotency_key,
            json(intent),
            json(verdict),
            timestamp,
            timestamp
          );
      }
      this.#recordDecision(intent, verdict, timestamp);
      const operation = this.getOperation(intent.project_id, intent.idempotency_key);
      if (!operation) throw new Error("Failed to reserve operation");
      return { status: "RESERVED", operation };
    });
  }

  completeOperation(operationId: string, result: unknown, timestamp = nowIso()): void {
    const update = this.#sqlite
      .prepare(
        `UPDATE policy_operations SET status = 'SUCCEEDED', result_json = ?, updated_at = ?
         WHERE operation_id = ? AND status = 'RESERVED'`
      )
      .run(json(result), timestamp, operationId);
    if (update.changes !== 1) {
      throw new PolicyStoreConflictError(
        "Reserved operation is no longer available for completion"
      );
    }
  }

  completeOperationInTransaction(
    database: DatabaseSync,
    operationId: string,
    result: unknown
  ): void {
    if (database !== this.#sqlite || !database.isTransaction) {
      throw new PolicyStoreConflictError("Operation completion requires a shared transaction");
    }
    this.completeOperation(operationId, result);
  }

  failOperation(operationId: string, errorCode: string, timestamp = nowIso()): void {
    const update = this.#sqlite
      .prepare(
        `UPDATE policy_operations SET status = 'FAILED', error_code = ?, updated_at = ?
         WHERE operation_id = ? AND status = 'RESERVED'`
      )
      .run(errorCode, timestamp, operationId);
    if (update.changes !== 1) {
      throw new PolicyStoreConflictError("Reserved operation is no longer available for failure");
    }
  }
}
