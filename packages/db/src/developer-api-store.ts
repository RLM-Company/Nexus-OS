import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Value } from "typebox/value";
import {
  DeveloperTaskRequestSchema,
  DeveloperTaskViewSchema,
  DeveloperWebhookSubscriptionSchema,
  type DeveloperKeyIssued,
  type DeveloperKeyView,
  type DeveloperScope,
  type DeveloperTaskView,
  type DeveloperWebhookSubscription
} from "@cosmora/contracts";

const TOKEN_PREFIX = "cdev_";
const TOKEN_BYTES = 32;
const MAX_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export class DeveloperApiError extends Error {
  constructor(
    readonly code:
      | "KEY_NOT_FOUND"
      | "KEY_REVOKED"
      | "KEY_EXPIRED"
      | "SCOPE_DENIED"
      | "INVALID_REQUEST"
      | "TASK_CONFLICT"
      | "TASK_NOT_FOUND"
      | "WEBHOOK_NOT_FOUND"
      | "OWNER_DATA_FENCED"
      | "TASK_EXECUTOR_UNAVAILABLE"
      | "PROJECT_REQUIRED"
      | "PROJECT_NOT_FOUND"
      | "FILES_UNSUPPORTED"
      | "FILE_NOT_FOUND"
      | "PROJECT_SCOPE_DENIED"
      | "MISSION_NOT_FOUND"
      | "OWNER_SESSION_REQUIRED"
      | "MISSION_VERSION_CONFLICT",
    message = code
  ) {
    super(message);
  }
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const tokenHash = (token: string) => sha256("cosmora.developer-api.v1\0" + token);
const bodyHash = (value: unknown) => sha256(JSON.stringify(value ?? null));

const terminal = new Set(["completed", "failed", "cancelled"]);
const webhookAttempts = 5;
export type DeveloperWebhookClaim = {
  delivery_id: string;
  webhook_id: string;
  owner_id: string;
  task_id: string;
  attempt: number;
  lease_id: string;
  payload_json: string;
};

/** Owns developer keys, durable tasks and webhook subscriptions. No billing dimension. */
export class DeveloperApiStore {
  constructor(private readonly db: DatabaseSync) {}

  private active(owner: string) {
    const row = this.db
      .prepare("SELECT state FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
      .get(owner) as { state: string } | undefined;
    if (row && row.state !== "active") throw new DeveloperApiError("OWNER_DATA_FENCED");
  }

  issue(
    ownerId: string,
    scopes: readonly DeveloperScope[],
    ttlMs: number,
    now = new Date()
  ): DeveloperKeyIssued {
    this.active(ownerId);
    if (!scopes.length || !Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS)
      throw new DeveloperApiError("INVALID_REQUEST");
    const token = TOKEN_PREFIX + randomBytes(TOKEN_BYTES).toString("base64url");
    const keyId = "dk_" + randomBytes(16).toString("hex");
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    this.db
      .prepare(
        "INSERT INTO developer_api_keys(key_id,owner_id,token_hash,scopes_json,created_at,expires_at,revoked_at,last_used_at) VALUES(?,?,?,?,?,?,NULL,NULL)"
      )
      .run(keyId, ownerId, tokenHash(token), JSON.stringify([...scopes]), createdAt, expiresAt);
    return {
      key_id: keyId,
      owner_id: ownerId,
      token,
      scopes: [...scopes],
      created_at: createdAt,
      expires_at: expiresAt
    };
  }

  /** Returns the owner-bound identity; never returns the token or its plaintext. */
  resolve(
    token: string,
    now = new Date()
  ): { owner_id: string; key_id: string; scopes: DeveloperScope[] } {
    if (!token.startsWith(TOKEN_PREFIX) || token.length > 256)
      throw new DeveloperApiError("KEY_NOT_FOUND");
    const hash = tokenHash(token);
    const row = this.db
      .prepare(
        "SELECT key_id,owner_id,scopes_json,expires_at,revoked_at FROM developer_api_keys WHERE token_hash=?"
      )
      .get(hash) as
      | {
          key_id: string;
          owner_id: string;
          scopes_json: string;
          expires_at: string;
          revoked_at: string | null;
        }
      | undefined;
    if (!row) throw new DeveloperApiError("KEY_NOT_FOUND");
    this.active(row.owner_id);
    if (row.revoked_at) throw new DeveloperApiError("KEY_REVOKED");
    if (new Date(row.expires_at).getTime() <= now.getTime())
      throw new DeveloperApiError("KEY_EXPIRED");
    this.db
      .prepare("UPDATE developer_api_keys SET last_used_at=? WHERE key_id=?")
      .run(now.toISOString(), row.key_id);
    return {
      owner_id: row.owner_id,
      key_id: row.key_id,
      scopes: JSON.parse(row.scopes_json) as DeveloperScope[]
    };
  }

  requireScope(keyId: string, scope: DeveloperScope) {
    const row = this.db
      .prepare(
        "SELECT scopes_json,owner_id,expires_at,revoked_at FROM developer_api_keys WHERE key_id=?"
      )
      .get(keyId) as
      | { scopes_json: string; owner_id: string; expires_at: string; revoked_at: string | null }
      | undefined;
    if (row) {
      this.active(row.owner_id);
      if (row.revoked_at) throw new DeveloperApiError("KEY_REVOKED");
      if (Date.parse(row.expires_at) <= Date.now()) throw new DeveloperApiError("KEY_EXPIRED");
    }
    if (!row || !(JSON.parse(row.scopes_json) as DeveloperScope[]).includes(scope))
      throw new DeveloperApiError("SCOPE_DENIED");
  }

  list(ownerId: string): DeveloperKeyView[] {
    this.active(ownerId);
    const rows = this.db
      .prepare(
        "SELECT key_id,owner_id,scopes_json,created_at,expires_at,revoked_at,last_used_at FROM developer_api_keys WHERE owner_id=? ORDER BY created_at DESC LIMIT 100"
      )
      .all(ownerId) as Array<Omit<DeveloperKeyView, "scopes"> & { scopes_json: string }>;
    return rows.map(({ scopes_json, ...rest }) => ({
      ...rest,
      scopes: JSON.parse(scopes_json) as DeveloperScope[]
    }));
  }

  revoke(ownerId: string, keyId: string, at = new Date()): DeveloperKeyView {
    this.active(ownerId);
    const result = this.db
      .prepare(
        "UPDATE developer_api_keys SET revoked_at=? WHERE key_id=? AND owner_id=? AND revoked_at IS NULL"
      )
      .run(at.toISOString(), keyId, ownerId);
    if (!result.changes) throw new DeveloperApiError("KEY_NOT_FOUND");
    const row = this.db
      .prepare(
        "SELECT key_id,owner_id,scopes_json,created_at,expires_at,revoked_at,last_used_at FROM developer_api_keys WHERE key_id=?"
      )
      .get(keyId) as Omit<DeveloperKeyView, "scopes"> & { scopes_json: string };
    const view: DeveloperKeyView = {
      ...row,
      scopes: JSON.parse(row.scopes_json) as DeveloperScope[]
    };
    return view;
  }

  createTask(ownerId: string, keyId: string, input: unknown, now = new Date()): DeveloperTaskView {
    this.active(ownerId);
    if (!Value.Check(DeveloperTaskRequestSchema, input))
      throw new DeveloperApiError("INVALID_REQUEST");
    const request = input;
    const hash = bodyHash({
      goal: request.goal,
      files: request.files ?? [],
      ...(request.project_id ? { project_id: request.project_id } : {})
    });
    const scopedRequestId = "dkreq_" + bodyHash([keyId, request.client_request_id]);
    const prior = this.db
      .prepare(
        "SELECT task_id,request_hash,status,goal,created_at,updated_at,result_file FROM developer_api_tasks WHERE owner_id=? AND key_id=? AND client_request_id IN (?,?)"
      )
      .get(ownerId, keyId, scopedRequestId, request.client_request_id) as
      (Omit<DeveloperTaskView, "owner_id"> & { request_hash: string }) | undefined;
    if (prior) {
      if (prior.request_hash !== hash) throw new DeveloperApiError("TASK_CONFLICT");
      return this.getTask(ownerId, prior.task_id);
    }
    const taskId = "dt_" + randomBytes(16).toString("hex");
    const at = now.toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "INSERT INTO developer_api_tasks(task_id,owner_id,key_id,client_request_id,goal,files_json,status,request_hash,result_file,created_at,updated_at) VALUES(?,?,?,?,?,?, 'queued', ?,NULL,?,?)"
        )
        .run(
          taskId,
          ownerId,
          keyId,
          scopedRequestId,
          request.goal,
          JSON.stringify(request.files ?? []),
          hash,
          at,
          at
        );
      if (request.project_id)
        this.db
          .prepare(
            "INSERT INTO developer_task_work_bindings(task_id,owner_id,key_id,project_id,work_id) VALUES(?,?,?,?,NULL)"
          )
          .run(taskId, ownerId, keyId, request.project_id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getTask(ownerId, taskId);
  }

  getTask(ownerId: string, taskId: string): DeveloperTaskView {
    this.active(ownerId);
    const row = this.db
      .prepare(
        "SELECT task_id,owner_id,status,goal,created_at,updated_at,result_file FROM developer_api_tasks WHERE task_id=? AND owner_id=?"
      )
      .get(taskId, ownerId) as DeveloperTaskView | undefined;
    if (!row) throw new DeveloperApiError("TASK_NOT_FOUND");
    if (!Value.Check(DeveloperTaskViewSchema, row)) throw new Error("INVALID_TASK_VIEW");
    return row;
  }

  listTasks(ownerId: string, keyId?: string): DeveloperTaskView[] {
    this.active(ownerId);
    return this.db
      .prepare(
        "SELECT task_id,owner_id,status,goal,created_at,updated_at,result_file FROM developer_api_tasks WHERE owner_id=? AND (? IS NULL OR key_id=?) ORDER BY created_at DESC LIMIT 100"
      )
      .all(ownerId, keyId ?? null, keyId ?? null) as unknown as DeveloperTaskView[];
  }

  taskForKey(ownerId: string, keyId: string, taskId: string): DeveloperTaskView {
    this.active(ownerId);
    if (
      !this.db
        .prepare("SELECT 1 FROM developer_api_tasks WHERE task_id=? AND owner_id=? AND key_id=?")
        .get(taskId, ownerId, keyId)
    )
      throw new DeveloperApiError("TASK_NOT_FOUND");
    return this.getTask(ownerId, taskId);
  }

  bindTask(ownerId: string, keyId: string, taskId: string, projectId: string) {
    this.taskForKey(ownerId, keyId, taskId);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO developer_task_work_bindings(task_id,owner_id,key_id,project_id,work_id) VALUES(?,?,?,?,NULL)"
      )
      .run(taskId, ownerId, keyId, projectId);
    const binding = this.taskBinding(ownerId, keyId, taskId);
    if (!binding || binding.project_id !== projectId) throw new DeveloperApiError("TASK_CONFLICT");
    return binding;
  }

  taskBinding(ownerId: string, keyId: string, taskId: string) {
    this.taskForKey(ownerId, keyId, taskId);
    return (
      (this.db
        .prepare(
          "SELECT task_id,owner_id,key_id,project_id,work_id,last_error FROM developer_task_work_bindings WHERE task_id=? AND owner_id=? AND key_id=?"
        )
        .get(taskId, ownerId, keyId) as
        | {
            task_id: string;
            owner_id: string;
            key_id: string;
            project_id: string;
            work_id: string | null;
            last_error: string | null;
          }
        | undefined) ?? null
    );
  }

  attachWork(ownerId: string, keyId: string, taskId: string, workId: string) {
    this.taskForKey(ownerId, keyId, taskId);
    this.db
      .prepare(
        "UPDATE developer_task_work_bindings SET work_id=? WHERE task_id=? AND owner_id=? AND key_id=? AND (work_id IS NULL OR work_id=?)"
      )
      .run(workId, taskId, ownerId, keyId, workId);
    if (this.taskBinding(ownerId, keyId, taskId)?.work_id !== workId)
      throw new DeveloperApiError("TASK_CONFLICT");
  }

  recoverTaskWork(ownerId: string, keyId: string, taskId: string): string | null {
    const binding = this.taskBinding(ownerId, keyId, taskId);
    if (!binding) return null;
    const row = this.db
      .prepare(
        `SELECT w.id FROM manager_work w
      JOIN projects p ON p.id=w.project_id AND p.owner_id=w.owner_id
      WHERE w.project_id=? AND w.owner_id=? AND w.client_request_id=?
        AND json_extract(w.state_json,'$.actor_id')=?`
      )
      .get(binding.project_id, ownerId, "developer-task-" + taskId, keyId) as
      { id: string } | undefined;
    return row?.id ?? null;
  }

  setTaskBindingError(ownerId: string, keyId: string, taskId: string, error: string | null) {
    this.taskForKey(ownerId, keyId, taskId);
    this.db
      .prepare(
        "UPDATE developer_task_work_bindings SET last_error=? WHERE task_id=? AND owner_id=? AND key_id=?"
      )
      .run(error, taskId, ownerId, keyId);
  }

  pendingTaskBindings(afterTaskId = "") {
    return this.db
      .prepare(
        "SELECT b.task_id,b.owner_id,b.key_id,b.project_id,b.work_id,b.last_error FROM developer_task_work_bindings b JOIN developer_api_tasks t ON t.task_id=b.task_id WHERE t.status NOT IN ('completed','failed','cancelled') AND b.task_id>? ORDER BY b.task_id LIMIT 100"
      )
      .all(afterTaskId) as {
      task_id: string;
      owner_id: string;
      key_id: string;
      project_id: string;
      work_id: string | null;
      last_error: string | null;
    }[];
  }

  setTaskStatus(
    ownerId: string,
    taskId: string,
    status: DeveloperTaskView["status"],
    resultFile: string | null = null
  ) {
    const at = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.active(ownerId);
      const row = this.db
        .prepare(
          "UPDATE developer_api_tasks SET status=?, result_file=COALESCE(?,result_file), updated_at=? WHERE task_id=? AND owner_id=? AND status NOT IN ('completed','failed','cancelled') RETURNING key_id"
        )
        .get(status, resultFile, at, taskId, ownerId) as { key_id: string } | undefined;
      if (row && terminal.has(status)) this.enqueueWebhook(ownerId, row.key_id, taskId, status, at);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getTask(ownerId, taskId);
  }

  private enqueueWebhook(owner: string, key: string, task: string, status: string, at: string) {
    const event = "task." + status;
    const hooks = this.db
      .prepare(
        `SELECT h.webhook_id FROM developer_api_webhooks h JOIN developer_api_keys k
        ON k.key_id=h.key_id AND k.owner_id=h.owner_id
        WHERE h.owner_id=? AND h.key_id=? AND h.revoked_at IS NULL
          AND k.revoked_at IS NULL AND k.expires_at>?
          AND EXISTS (SELECT 1 FROM json_each(h.events_json) WHERE value=?)`
      )
      .all(owner, key, at, event) as { webhook_id: string }[];
    const insert = this.db.prepare(
      `INSERT INTO developer_api_deliveries
        (delivery_id,webhook_id,owner_id,event,payload_sha256,attempt,status,created_at,task_id,payload_json,next_attempt_at)
        VALUES(?,?,?,?,?,0,'pending',?,?,?,?)`
    );
    for (const { webhook_id } of hooks) {
      const delivery_id = "dld_" + randomBytes(12).toString("hex");
      const payload = JSON.stringify({
        delivery_id,
        event,
        task_id: task,
        status,
        occurred_at: at,
        task_url: "/api/v1/developer/v1/tasks/" + encodeURIComponent(task)
      });
      insert.run(delivery_id, webhook_id, owner, event, sha256(payload), at, task, payload, at);
    }
  }

  claimWebhook(now = new Date()): DeveloperWebhookClaim | null {
    const at = now.toISOString();
    // Recover leases held by a stopped process. Reuse the event ID and payload.
    this.db
      .prepare(
        `UPDATE developer_api_deliveries SET status='failed',
        last_error=CASE WHEN attempt>=? THEN 'ATTEMPTS_EXHAUSTED' ELSE 'GRANT_UNAVAILABLE' END,
        lease_id=NULL, lease_until=NULL
      WHERE task_id IS NOT NULL AND status='pending' AND (lease_until IS NULL OR lease_until<=?)
        AND (attempt>=? OR NOT EXISTS (
          SELECT 1 FROM developer_api_webhooks h JOIN developer_api_keys k ON k.key_id=h.key_id
          JOIN developer_api_tasks t ON t.task_id=developer_api_deliveries.task_id AND t.key_id=k.key_id
          WHERE h.webhook_id=developer_api_deliveries.webhook_id AND h.owner_id=developer_api_deliveries.owner_id
          AND k.owner_id=h.owner_id AND t.owner_id=h.owner_id
          AND h.revoked_at IS NULL AND k.revoked_at IS NULL AND k.expires_at>?))`
      )
      .run(webhookAttempts, at, webhookAttempts, at);
    return (
      (this.db
        .prepare(
          `UPDATE developer_api_deliveries
       SET attempt=attempt+1,lease_id=?,lease_until=?
       WHERE delivery_id=(
         SELECT delivery_id FROM developer_api_deliveries d
         WHERE task_id IS NOT NULL AND status='pending' AND attempt<?
           AND next_attempt_at<=? AND (lease_until IS NULL OR lease_until<=?)
           AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle life
                            WHERE life.owner_id=d.owner_id AND life.state<>'active')
         ORDER BY next_attempt_at, delivery_id LIMIT 1
       )
       RETURNING delivery_id,webhook_id,owner_id,task_id,attempt,lease_id,payload_json`
        )
        .get(
          randomBytes(16).toString("hex"),
          new Date(now.getTime() + 30_000).toISOString(),
          webhookAttempts,
          at,
          at
        ) as DeveloperWebhookClaim | undefined) ?? null
    );
  }

  webhookTarget(claim: DeveloperWebhookClaim, now = new Date()) {
    const row = this.db
      .prepare(
        `SELECT h.url,h.secret_hash,d.payload_sha256
       FROM developer_api_deliveries d JOIN developer_api_webhooks h
          ON h.webhook_id=d.webhook_id AND h.owner_id=d.owner_id
       JOIN developer_api_keys k ON k.key_id=h.key_id AND k.owner_id=d.owner_id
       JOIN developer_api_tasks t ON t.task_id=d.task_id AND t.key_id=k.key_id AND t.owner_id=d.owner_id
       JOIN developer_task_work_bindings b ON b.task_id=t.task_id AND b.owner_id=t.owner_id AND b.key_id=t.key_id
       JOIN projects p ON p.id=b.project_id AND p.owner_id=t.owner_id
       WHERE d.delivery_id=? AND d.lease_id=? AND d.lease_until>? AND d.status='pending'
         AND h.revoked_at IS NULL AND k.revoked_at IS NULL AND k.expires_at>?
         AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle life
                         WHERE life.owner_id=d.owner_id AND life.state<>'active')`
      )
      .get(claim.delivery_id, claim.lease_id, now.toISOString(), now.toISOString()) as
      { url: string; secret_hash: string; payload_sha256: string } | undefined;
    if (!row || row.payload_sha256 !== sha256(claim.payload_json)) return null;
    return { url: row.url, key: Buffer.from(row.secret_hash, "hex") };
  }

  finishWebhook(
    claim: DeveloperWebhookClaim,
    result: { status: number | null; error: string | null; retry: boolean },
    now = new Date()
  ) {
    const retry = result.retry && claim.attempt < webhookAttempts;
    // 1, 2, 4 and 8 seconds, with a hard cap on total attempts.
    const next = new Date(now.getTime() + 1000 * 2 ** (claim.attempt - 1)).toISOString();
    this.db
      .prepare(
        `UPDATE developer_api_deliveries SET status=?,last_http_status=?,last_error=?,
        next_attempt_at=?,lease_id=NULL,lease_until=NULL
        WHERE delivery_id=? AND lease_id=? AND status='pending'`
      )
      .run(
        retry ? "pending" : result.error ? "failed" : "delivered",
        result.status,
        result.error,
        retry ? next : null,
        claim.delivery_id,
        claim.lease_id
      );
  }

  webhookDeliveries(owner: string, key: string, webhook: string) {
    this.active(owner);
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM developer_api_webhooks WHERE webhook_id=? AND owner_id=? AND key_id=?"
        )
        .get(webhook, owner, key)
    )
      throw new DeveloperApiError("WEBHOOK_NOT_FOUND");
    return this.db
      .prepare(
        `SELECT delivery_id,task_id,event,attempt,status,created_at,next_attempt_at,last_http_status,last_error
       FROM developer_api_deliveries WHERE webhook_id=? AND owner_id=? AND task_id IS NOT NULL
       ORDER BY created_at DESC, delivery_id DESC LIMIT 100`
      )
      .all(webhook, owner);
  }

  subscribe(
    ownerId: string,
    url: string,
    events: string[],
    now = new Date(),
    keyId?: string
  ): { subscription: DeveloperWebhookSubscription; secret: string } {
    this.active(ownerId);
    if (keyId) this.requireScope(keyId, "webhooks.write");
    if (
      !url.startsWith("https://") ||
      !events.length ||
      events.length > 20 ||
      (keyId && new Set(events).size !== events.length)
    )
      throw new DeveloperApiError("INVALID_REQUEST");
    if (
      keyId &&
      Number(
        this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM developer_api_webhooks WHERE key_id=? AND revoked_at IS NULL"
          )
          .get(keyId)?.count
      ) >= 20
    )
      throw new DeveloperApiError("INVALID_REQUEST");
    const secret = "whsec_" + randomBytes(32).toString("base64url");
    const webhookId = "wh_" + randomBytes(16).toString("hex");
    const subscription: DeveloperWebhookSubscription = {
      webhook_id: webhookId,
      owner_id: ownerId,
      url,
      events,
      created_at: now.toISOString(),
      revoked_at: null
    };
    if (!Value.Check(DeveloperWebhookSubscriptionSchema, subscription))
      throw new DeveloperApiError("INVALID_REQUEST");
    this.db
      .prepare(
        "INSERT INTO developer_api_webhooks(webhook_id,owner_id,url,events_json,secret_hash,created_at,revoked_at,key_id) VALUES(?,?,?,?,?,?,NULL,?)"
      )
      .run(
        webhookId,
        ownerId,
        url,
        JSON.stringify(events),
        sha256(secret),
        subscription.created_at,
        keyId ?? null
      );
    return { subscription, secret };
  }

  subscriptions(ownerId: string, keyId?: string): DeveloperWebhookSubscription[] {
    this.active(ownerId);
    const rows = this.db
      .prepare(
        "SELECT webhook_id,owner_id,url,events_json,created_at,revoked_at FROM developer_api_webhooks WHERE owner_id=? AND revoked_at IS NULL AND (? IS NULL OR key_id=?) ORDER BY created_at DESC LIMIT 100"
      )
      .all(ownerId, keyId ?? null, keyId ?? null) as Array<
      Omit<DeveloperWebhookSubscription, "events"> & { events_json: string }
    >;
    return rows.map(({ events_json, ...rest }) => ({
      ...rest,
      events: JSON.parse(events_json) as string[]
    }));
  }

  revokeWebhook(ownerId: string, webhookId: string, keyId?: string) {
    this.active(ownerId);
    const result = this.db
      .prepare(
        "UPDATE developer_api_webhooks SET revoked_at=? WHERE webhook_id=? AND owner_id=? AND revoked_at IS NULL AND (? IS NULL OR key_id=?)"
      )
      .run(new Date().toISOString(), webhookId, ownerId, keyId ?? null, keyId ?? null);
    if (!result.changes) throw new DeveloperApiError("WEBHOOK_NOT_FOUND");
  }

  /** HMAC key is the stored digest; the raw secret is shown once at subscription. */
  signingKey(webhookId: string): Buffer | null {
    const row = this.db
      .prepare(
        `SELECT h.secret_hash FROM developer_api_webhooks h WHERE h.webhook_id=? AND h.revoked_at IS NULL
          AND (h.key_id IS NULL OR EXISTS (SELECT 1 FROM developer_api_keys k
            WHERE k.key_id=h.key_id AND k.owner_id=h.owner_id AND k.revoked_at IS NULL AND k.expires_at>?))
          AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle life
              WHERE life.owner_id=h.owner_id AND life.state<>'active')`
      )
      .get(webhookId, new Date().toISOString()) as { secret_hash: string } | undefined;
    return row ? Buffer.from(row.secret_hash, "hex") : null;
  }

  recordUsage(
    ownerId: string,
    keyId: string,
    usage: {
      request_id: string;
      run_id?: string;
      model: string;
      input_tokens: number;
      output_tokens: number;
      first_token_ms?: number;
      total_ms?: number;
    }
  ) {
    this.active(ownerId);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO developer_api_usage(usage_id,owner_id,key_id,request_id,run_id,model,input_tokens,output_tokens,first_token_ms,total_ms,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
      )
      .run(
        "du_" + randomBytes(12).toString("hex"),
        ownerId,
        keyId,
        usage.request_id,
        usage.run_id ?? null,
        usage.model,
        usage.input_tokens,
        usage.output_tokens,
        usage.first_token_ms ?? null,
        usage.total_ms ?? null,
        new Date().toISOString()
      );
  }

  /** Read-only Work ledger projection; checkpoints retain failed/cancelled run IDs. */
  taskUsage(ownerId: string, keyId: string, taskId: string) {
    this.taskForKey(ownerId, keyId, taskId);
    return this.db
      .prepare(
        `
      SELECT u.run_id, u.attempt, u.status, u.model_resolved AS model,
        u.actual_input_tokens AS input_tokens, u.actual_output_tokens AS output_tokens,
        u.calculated_cost_amount, u.currency, u.error_code, u.created_at, u.updated_at
      FROM model_usage_ledger u
      JOIN projects p ON p.id=u.project_id AND p.owner_id=?
      JOIN developer_task_work_bindings b ON b.project_id=p.id AND b.task_id=? AND b.owner_id=? AND b.key_id=?
      JOIN manager_work w ON w.id=b.work_id AND w.owner_id=b.owner_id AND w.project_id=b.project_id
      WHERE u.run_id IN (SELECT DISTINCT json_extract(c.state_json, '$.inflight_run_id')
        FROM work_checkpoints c WHERE c.work_id=b.work_id)
      ORDER BY u.created_at, u.run_id, u.attempt
    `
      )
      .all(ownerId, taskId, ownerId, keyId);
  }

  listUsage(ownerId: string, keyId?: string) {
    this.active(ownerId);
    return this.db
      .prepare(
        "SELECT request_id,run_id,model,input_tokens,output_tokens,first_token_ms,total_ms,created_at FROM developer_api_usage WHERE owner_id=? AND (? IS NULL OR key_id=?) ORDER BY created_at DESC LIMIT 100"
      )
      .all(ownerId, keyId ?? null, keyId ?? null);
  }

  ownerOfWebhook(webhookId: string): string | null {
    const row = this.db
      .prepare(
        "SELECT owner_id FROM developer_api_webhooks WHERE webhook_id=? AND revoked_at IS NULL"
      )
      .get(webhookId) as { owner_id: string } | undefined;
    return row?.owner_id ?? null;
  }

  recordDelivery(
    ownerId: string,
    webhookId: string,
    event: string,
    payload: unknown,
    attempt: number
  ) {
    this.active(ownerId);
    const digest = bodyHash(payload);
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO developer_api_deliveries(delivery_id,webhook_id,owner_id,event,payload_sha256,attempt,status,created_at) VALUES(?,?,?,?,?,?,'pending',?)"
      )
      .run(
        "dld_" + randomBytes(12).toString("hex"),
        webhookId,
        ownerId,
        event,
        digest,
        attempt,
        new Date().toISOString()
      );
    return result.changes === 1;
  }

  static safeEqual(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  }
}
