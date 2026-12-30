import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type DispatchKind = "message" | "work_task" | "koscode_task" | "team_task";
export type DispatchMode = "once" | "daily" | "weekdays" | "weekly";
export type DispatchStatus = "scheduled" | "ready" | "dispatched" | "cancelled";
export type ScheduledDispatch = {
  id: string;
  owner_id: string;
  client_request_id: string;
  chat_id: string | null;
  project_id: string | null;
  kind: DispatchKind;
  mode: DispatchMode;
  due_at: string;
  payload: {
    text: string;
    title?: string;
    automatic?: "chat" | "reminder";
    interval_minutes?: number;
    until_at?: string;
    time_zone?: string;
    web_search?: boolean;
    github_run_id?: number;
    github_head_sha?: string;
    email_notify?: boolean;
    initial_due_at?: string;
    manual_parent_id?: string;
  };
  status: DispatchStatus;
  created_at: string;
  updated_at: string;
};
export type ScheduledTaskOccurrence = {
  id: string;
  schedule_id: string;
  owner_id: string;
  due_at: string;
  state: "pending" | "dispatched" | "reminded" | "failed";
  run_id: string | null;
  error_code: string | null;
  mail_state: "submitting" | "submitted" | "uncertain" | "unavailable" | null;
  mail_updated_at: string | null;
  created_at: string;
  updated_at: string;
};

export class ScheduledDispatchError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "CONFLICT" | "NOT_FOUND" | "FORBIDDEN") {
    super(code);
  }
}
type Row = Omit<ScheduledDispatch, "payload"> & { payload_json: string };
const decode = (row: Row): ScheduledDispatch => ({
  ...row,
  chat_id: row.chat_id ?? null,
  project_id: row.project_id ?? null,
  payload: JSON.parse(row.payload_json) as ScheduledDispatch["payload"]
});

/** Persisted schedule for delayed chat messages and task placement.
 * Stars drafts are collected by the existing automation scheduler. */
export class ScheduledDispatchStore {
  constructor(
    private readonly sql: DatabaseSync,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  create(input: {
    ownerId: string;
    clientRequestId: string;
    chatId: string | null;
    projectId: string | null;
    kind: DispatchKind;
    mode: DispatchMode;
    dueAt: string;
    payload: ScheduledDispatch["payload"];
    requireFuture?: boolean;
  }): ScheduledDispatch {
    const kinds: DispatchKind[] = ["message", "work_task", "koscode_task", "team_task"];
    const modes: DispatchMode[] = ["once", "daily", "weekdays", "weekly"];
    if (
      !input.ownerId ||
      !input.clientRequestId ||
      !kinds.includes(input.kind) ||
      !modes.includes(input.mode) ||
      !Number.isFinite(Date.parse(input.dueAt)) ||
      new Date(input.dueAt).toISOString() !== input.dueAt ||
      !input.payload?.text?.trim() ||
      input.payload.text.length > 100_000 ||
      (input.kind === "message" && !input.chatId && input.payload.automatic !== "reminder") ||
      (input.payload.automatic !== undefined &&
        (input.kind !== "message" || !["chat", "reminder"].includes(input.payload.automatic))) ||
      (input.payload.interval_minutes !== undefined &&
        (!input.payload.automatic ||
          !Number.isInteger(input.payload.interval_minutes) ||
          input.payload.interval_minutes < 1 ||
          input.payload.interval_minutes > 43200)) ||
      (input.payload.until_at !== undefined &&
        (!Number.isFinite(Date.parse(input.payload.until_at)) ||
          Date.parse(input.payload.until_at) < Date.parse(input.dueAt) ||
          new Date(input.payload.until_at).toISOString() !== input.payload.until_at)) ||
      (input.payload.github_run_id !== undefined &&
        (!input.payload.automatic ||
          input.mode !== "once" ||
          input.payload.interval_minutes !== undefined ||
          !Number.isSafeInteger(input.payload.github_run_id) ||
          input.payload.github_run_id < 1 ||
          !/^[a-f0-9]{40}$/.test(input.payload.github_head_sha ?? "") ||
          !input.payload.until_at)) ||
      (input.payload.github_run_id === undefined && input.payload.github_head_sha !== undefined) ||
      (input.payload.email_notify !== undefined &&
        (!input.payload.automatic || typeof input.payload.email_notify !== "boolean")) ||
      (input.kind !== "message" && !input.projectId)
    )
      throw new ScheduledDispatchError("INVALID_INPUT");
    const payload =
      input.payload.automatic || (input.kind === "team_task" && input.mode !== "once")
        ? { ...input.payload, initial_due_at: input.dueAt }
        : input.payload;
    // Идемпотентность: повтор того же client_request_id возвращает прежнюю запись.
    const existing = this.sql
      .prepare("SELECT * FROM scheduled_dispatches WHERE owner_id=? AND client_request_id=?")
      .get(input.ownerId, input.clientRequestId) as Row | undefined;
    if (existing) {
      const current = decode(existing);
      const initialDueAt = current.payload.initial_due_at ?? current.due_at;
      // Older recurring Stars schedules did not record the original date.
      const savedPayload =
        current.kind === "team_task" && current.mode !== "once"
          ? { ...current.payload, initial_due_at: initialDueAt }
          : current.payload;
      if (
        existing.kind !== input.kind ||
        existing.mode !== input.mode ||
        JSON.stringify(savedPayload) !== JSON.stringify(payload) ||
        initialDueAt !== input.dueAt ||
        existing.chat_id !== (input.chatId ?? null) ||
        existing.project_id !== (input.projectId ?? null)
      )
        throw new ScheduledDispatchError("CONFLICT");
      return current;
    }
    if (!this.automaticWritable(input.ownerId)) throw new ScheduledDispatchError("FORBIDDEN");
    const at = this.now();
    if (input.requireFuture && input.dueAt <= at) throw new ScheduledDispatchError("INVALID_INPUT");
    if (input.payload.automatic) {
      const active = this.sql
        .prepare(
          "SELECT COUNT(*) AS count FROM scheduled_dispatches WHERE owner_id=? AND status IN ('scheduled','ready') AND json_extract(payload_json,'$.automatic') IS NOT NULL"
        )
        .get(input.ownerId) as { count: number };
      if (active.count >= 30) throw new ScheduledDispatchError("CONFLICT");
    }
    const id = randomUUID();
    this.sql
      .prepare(
        `INSERT INTO scheduled_dispatches
          (id,owner_id,client_request_id,chat_id,project_id,kind,mode,due_at,payload_json,status,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        input.ownerId,
        input.clientRequestId,
        input.chatId ?? null,
        input.projectId ?? null,
        input.kind,
        input.mode,
        input.dueAt,
        JSON.stringify(payload),
        "scheduled",
        at,
        at
      );
    return this.get(id, input.ownerId)!;
  }

  /** Explicit one-off request, with a durable receipt and unchanged original cadence. */
  queueRunNow(id: string, ownerId: string, requestId: string): ScheduledDispatch {
    if (!requestId || requestId.length > 128) throw new ScheduledDispatchError("INVALID_INPUT");
    if (!this.automaticWritable(ownerId)) throw new ScheduledDispatchError("FORBIDDEN");
    const clientRequestId =
      "manual:" +
      createHash("sha256")
        .update(JSON.stringify([id, requestId]))
        .digest("hex");
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const source = this.get(id, ownerId);
      if (!source) throw new ScheduledDispatchError("NOT_FOUND");
      const prior = this.sql
        .prepare("SELECT * FROM scheduled_dispatches WHERE owner_id=? AND client_request_id=?")
        .get(ownerId, clientRequestId) as Row | undefined;
      if (prior) {
        const child = decode(prior);
        if (child.payload.manual_parent_id !== id) throw new ScheduledDispatchError("CONFLICT");
        this.sql.exec("COMMIT");
        return child;
      }
      const now = this.now();
      if (
        source.kind !== "message" ||
        !source.payload.automatic ||
        source.payload.manual_parent_id ||
        source.payload.github_run_id !== undefined ||
        source.status !== "scheduled" ||
        source.due_at <= now ||
        (source.payload.until_at && source.payload.until_at < now)
      )
        throw new ScheduledDispatchError("CONFLICT");
      const active = this.sql
        .prepare(
          `SELECT 1 FROM scheduled_dispatches d
        WHERE d.owner_id=? AND (d.id=? OR json_extract(d.payload_json,'$.manual_parent_id')=?)
        AND ((d.id<>? AND d.status IN ('scheduled','ready'))
          OR EXISTS (SELECT 1 FROM scheduled_task_occurrences o
            LEFT JOIN general_chat_runs r ON r.id=o.run_id
            WHERE o.schedule_id=d.id AND o.owner_id=d.owner_id
            AND (o.state='pending' OR r.status IN ('queued','running'))))
        LIMIT 1`
        )
        .get(ownerId, id, id, id);
      if (active) throw new ScheduledDispatchError("CONFLICT");
      const child = this.create({
        ownerId,
        clientRequestId,
        chatId: source.chat_id,
        projectId: source.project_id,
        kind: "message",
        mode: "once",
        dueAt: now,
        payload: {
          text: source.payload.text,
          automatic: source.payload.automatic,
          manual_parent_id: id,
          ...(source.payload.title ? { title: source.payload.title } : {}),
          ...(source.payload.time_zone ? { time_zone: source.payload.time_zone } : {}),
          ...(source.payload.until_at ? { until_at: source.payload.until_at } : {}),
          ...(source.payload.web_search ? { web_search: true } : {}),
          ...(source.payload.email_notify ? { email_notify: true } : {})
        }
      });
      this.sql.exec("COMMIT");
      return child;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  get(id: string, ownerId: string): ScheduledDispatch | null {
    const row = this.sql
      .prepare("SELECT * FROM scheduled_dispatches WHERE id=? AND owner_id=?")
      .get(id, ownerId) as Row | undefined;
    return row ? decode(row) : null;
  }

  list(ownerId: string): ScheduledDispatch[] {
    return (
      this.sql
        .prepare("SELECT * FROM scheduled_dispatches WHERE owner_id=? ORDER BY due_at ASC, id ASC")
        .all(ownerId) as Row[]
    ).map(decode);
  }

  /** Только записи этого владельца, готовые к тику. */
  due(ownerId: string, nowIso: string): ScheduledDispatch[] {
    return (
      this.sql
        .prepare(
          "SELECT * FROM scheduled_dispatches WHERE owner_id=? AND status='scheduled' AND due_at<=? ORDER BY due_at ASC"
        )
        .all(ownerId, nowIso) as Row[]
    ).map(decode);
  }

  automaticWritable(owner: string): boolean {
    return (
      !this.sql
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(owner) &&
      !this.sql.prepare("SELECT 1 FROM work_owner_fences WHERE owner_id=? AND fenced=1").get(owner)
    );
  }

  dueAutomatic(nowIso: string, github = false): ScheduledDispatch[] {
    return (
      this.sql
        .prepare(
          `SELECT d.* FROM scheduled_dispatches d
      WHERE d.kind='message' AND d.status IN ('scheduled','ready') AND d.due_at<=?
        AND json_extract(d.payload_json,'$.automatic') IN ('chat','reminder')
        AND (json_extract(d.payload_json,'$.github_run_id') IS NOT NULL)=?
        AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=d.owner_id AND l.state<>'active')
        AND NOT EXISTS (SELECT 1 FROM work_owner_fences f WHERE f.owner_id=d.owner_id AND f.fenced=1)
        AND NOT EXISTS (SELECT 1 FROM scheduled_task_occurrences o
          JOIN general_chat_runs r ON r.id=o.run_id
          JOIN scheduled_dispatches sibling ON sibling.id=o.schedule_id AND sibling.owner_id=d.owner_id
          WHERE o.owner_id=d.owner_id AND r.status IN ('queued','running')
          AND COALESCE(json_extract(sibling.payload_json,'$.manual_parent_id'),sibling.id)
            = COALESCE(json_extract(d.payload_json,'$.manual_parent_id'),d.id))
      ORDER BY d.due_at,d.id LIMIT 50`
        )
        .all(nowIso, Number(github)) as Row[]
    ).map(decode);
  }

  deferGithub(item: ScheduledDispatch, now: string): boolean {
    if (!item.payload.github_run_id || !this.automaticWritable(item.owner_id)) return false;
    const next = new Date(Date.parse(now) + 60_000).toISOString();
    return Boolean(
      this.sql
        .prepare(
          `UPDATE scheduled_dispatches SET due_at=?,status='scheduled',updated_at=?
      WHERE id=? AND owner_id=? AND due_at=? AND status IN ('ready','scheduled')
      AND NOT EXISTS(SELECT 1 FROM scheduled_task_occurrences o WHERE o.schedule_id=scheduled_dispatches.id AND o.due_at=scheduled_dispatches.due_at)
      AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=scheduled_dispatches.owner_id AND l.state<>'active')
      AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=scheduled_dispatches.owner_id AND f.fenced=1)`
        )
        .run(next, now, item.id, item.owner_id, item.due_at).changes
    );
  }

  dueEmails(): { id: string; owner_id: string }[] {
    return this.sql
      .prepare(
        `SELECT o.id,o.owner_id
      FROM scheduled_task_occurrences o JOIN scheduled_dispatches d ON d.id=o.schedule_id AND d.owner_id=o.owner_id
      LEFT JOIN general_chat_runs r ON r.id=o.run_id AND r.chat_id=d.chat_id
      WHERE o.mail_state IS NULL AND json_extract(d.payload_json,'$.email_notify')=1
        AND (o.state IN ('reminded','failed') OR (o.state='dispatched' AND r.status IN ('succeeded','failed','cancelled')))
        AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=o.owner_id AND l.state<>'active')
        AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=o.owner_id AND f.fenced=1)
      ORDER BY o.updated_at,o.id LIMIT 4`
      )
      .all() as { id: string; owner_id: string }[];
  }

  claimEmail(id: string, owner: string, now: string): boolean {
    if (!this.automaticWritable(owner)) return false;
    return Boolean(
      this.sql
        .prepare(
          `UPDATE scheduled_task_occurrences SET mail_state='submitting',mail_updated_at=?
      WHERE id=? AND owner_id=? AND mail_state IS NULL
      AND NOT EXISTS(SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=scheduled_task_occurrences.owner_id AND l.state<>'active')
      AND NOT EXISTS(SELECT 1 FROM work_owner_fences f WHERE f.owner_id=scheduled_task_occurrences.owner_id AND f.fenced=1)
      AND EXISTS(SELECT 1 FROM scheduled_dispatches d WHERE d.id=scheduled_task_occurrences.schedule_id AND d.owner_id=scheduled_task_occurrences.owner_id AND json_extract(d.payload_json,'$.email_notify')=1)`
        )
        .run(now, id, owner).changes
    );
  }

  finishEmail(
    id: string,
    owner: string,
    state: "submitted" | "uncertain" | "unavailable",
    now: string
  ): void {
    if (!this.automaticWritable(owner)) return;
    this.sql
      .prepare(
        "UPDATE scheduled_task_occurrences SET mail_state=?,mail_updated_at=? WHERE id=? AND owner_id=? AND mail_state='submitting'"
      )
      .run(state, now, id, owner);
  }

  occurrences(owner: string): ScheduledTaskOccurrence[] {
    return this.sql
      .prepare(
        "SELECT * FROM scheduled_task_occurrences WHERE owner_id=? ORDER BY due_at DESC LIMIT 100"
      )
      .all(owner) as ScheduledTaskOccurrence[];
  }

  beginAutomatic(item: ScheduledDispatch, now: string): ScheduledTaskOccurrence | null {
    if (!this.automaticWritable(item.owner_id)) return null;
    const id = createHash("sha256")
      .update(JSON.stringify([item.owner_id, item.id, item.due_at]))
      .digest("hex");
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const current = this.get(item.id, item.owner_id);
      if (
        !current ||
        !current.payload.automatic ||
        current.due_at !== item.due_at ||
        !["scheduled", "ready"].includes(current.status) ||
        current.due_at > now ||
        !this.automaticWritable(item.owner_id)
      ) {
        this.sql.exec("COMMIT");
        return null;
      }
      const group = current.payload.manual_parent_id ?? current.id;
      const runningSibling = this.sql
        .prepare(
          `SELECT 1 FROM scheduled_task_occurrences o
        JOIN general_chat_runs r ON r.id=o.run_id
        JOIN scheduled_dispatches sibling ON sibling.id=o.schedule_id AND sibling.owner_id=o.owner_id
        WHERE o.owner_id=? AND sibling.id<>? AND r.status IN ('queued','running')
        AND COALESCE(json_extract(sibling.payload_json,'$.manual_parent_id'),sibling.id)=?`
        )
        .get(item.owner_id, item.id, group);
      if (runningSibling) {
        this.sql.exec("COMMIT");
        return null;
      }
      this.sql
        .prepare(
          "INSERT OR IGNORE INTO scheduled_task_occurrences(id,schedule_id,owner_id,due_at,state,created_at,updated_at) VALUES(?,?,?,?,'pending',?,?)"
        )
        .run(id, item.id, item.owner_id, item.due_at, now, now);
      this.sql
        .prepare(
          "UPDATE scheduled_dispatches SET status='ready',updated_at=? WHERE id=? AND owner_id=? AND due_at=? AND status='scheduled'"
        )
        .run(now, item.id, item.owner_id, item.due_at);
      const occurrence = this.sql
        .prepare("SELECT * FROM scheduled_task_occurrences WHERE id=? AND owner_id=?")
        .get(id, item.owner_id) as ScheduledTaskOccurrence;
      this.sql.exec("COMMIT");
      return occurrence;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  finishAutomatic(
    item: ScheduledDispatch,
    occurrence: ScheduledTaskOccurrence,
    state: "dispatched" | "reminded" | "failed",
    next: string | null,
    now: string,
    runId: string | null = null,
    errorCode: string | null = null
  ): boolean {
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const current = this.get(item.id, item.owner_id);
      if (
        !this.automaticWritable(item.owner_id) ||
        current?.status !== "ready" ||
        current.due_at !== item.due_at
      ) {
        this.sql.exec("COMMIT");
        return false;
      }
      const updated = this.sql
        .prepare(
          "UPDATE scheduled_task_occurrences SET state=?,run_id=?,error_code=?,updated_at=? WHERE id=? AND owner_id=? AND state='pending'"
        )
        .run(state, runId, errorCode, now, occurrence.id, item.owner_id);
      if (updated.changes)
        this.sql
          .prepare(
            "UPDATE scheduled_dispatches SET status=?,due_at=?,updated_at=? WHERE id=? AND owner_id=? AND status='ready' AND due_at=?"
          )
          .run(
            next ? "scheduled" : "dispatched",
            next ?? item.due_at,
            now,
            item.id,
            item.owner_id,
            item.due_at
          );
      this.sql.exec("COMMIT");
      return Boolean(updated.changes);
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  dueTeamTasks(nowIso: string): ScheduledDispatch[] {
    return (
      this.sql
        .prepare(
          "SELECT d.* FROM scheduled_dispatches d JOIN projects p ON p.id=d.project_id AND p.owner_id=d.owner_id " +
            "WHERE d.kind='team_task' AND d.status IN ('scheduled','ready') AND d.due_at<=? " +
            "AND p.status IN ('ACTIVE','DRAFT') " +
            "AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=d.owner_id AND l.state<>'active') " +
            "AND NOT EXISTS (SELECT 1 FROM work_owner_fences f WHERE f.owner_id=d.owner_id AND f.fenced=1) " +
            "ORDER BY d.due_at,d.id LIMIT 50"
        )
        .all(nowIso) as Row[]
    ).map(decode);
  }

  /** Commit the Stars draft, receipt and schedule together. Expiry closes the
   * schedule with a failed receipt and never invokes the mission callback. */
  completeTeamOccurrence(
    item: ScheduledDispatch,
    nextDueAt: string | null,
    nowIso: string,
    createMission: () => void
  ): boolean {
    const expired = Boolean(item.payload.until_at && nowIso > item.payload.until_at);
    const next = expired ? null : nextDueAt;
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      const updated = this.sql
        .prepare(
          "UPDATE scheduled_dispatches SET status=?,due_at=?,updated_at=?, " +
            "payload_json=CASE WHEN mode<>'once' AND json_extract(payload_json,'$.initial_due_at') IS NULL " +
            "THEN json_set(payload_json,'$.initial_due_at',due_at) ELSE payload_json END " +
            "WHERE id=? AND owner_id=? AND kind='team_task' AND status IN ('scheduled','ready') AND due_at=? AND due_at<=? " +
            "AND EXISTS (SELECT 1 FROM projects p WHERE p.id=project_id AND p.owner_id=scheduled_dispatches.owner_id AND p.status IN ('ACTIVE','DRAFT')) " +
            "AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l WHERE l.owner_id=scheduled_dispatches.owner_id AND l.state<>'active') " +
            "AND NOT EXISTS (SELECT 1 FROM work_owner_fences f WHERE f.owner_id=scheduled_dispatches.owner_id AND f.fenced=1)"
        )
        .run(
          expired ? "cancelled" : next ? "scheduled" : "dispatched",
          next ?? item.due_at,
          nowIso,
          item.id,
          item.owner_id,
          item.due_at,
          nowIso
        );
      if (updated.changes) {
        if (!expired) createMission();
        const id = createHash("sha256")
          .update(JSON.stringify([item.owner_id, item.id, item.due_at]))
          .digest("hex");
        this.sql
          .prepare(
            "INSERT INTO scheduled_task_occurrences " +
              "(id,schedule_id,owner_id,due_at,state,error_code,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)"
          )
          .run(
            id,
            item.id,
            item.owner_id,
            item.due_at,
            expired ? "failed" : "dispatched",
            expired ? "SCHEDULE_EXPIRED" : null,
            nowIso,
            nowIso
          );
      }
      this.sql.exec("COMMIT");
      return Boolean(updated.changes) && !expired;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  markReady(ids: string[], ownerId: string): void {
    const at = this.now();
    const stmt = this.sql.prepare(
      "UPDATE scheduled_dispatches SET status='ready', updated_at=? WHERE id=? AND owner_id=? AND status='scheduled'"
    );
    for (const id of ids) stmt.run(at, id, ownerId);
  }

  reschedule(id: string, ownerId: string, nextDueAt: string, completedDueAt: string): void {
    this.sql
      .prepare(
        "UPDATE scheduled_dispatches SET due_at=?, status='scheduled', updated_at=? WHERE id=? AND owner_id=? AND status='ready' AND due_at=?"
      )
      .run(nextDueAt, this.now(), id, ownerId, completedDueAt);
  }

  markDispatched(id: string, ownerId: string): boolean {
    const result = this.sql
      .prepare(
        "UPDATE scheduled_dispatches SET status='dispatched', updated_at=? WHERE id=? AND owner_id=? AND status='ready'"
      )
      .run(this.now(), id, ownerId);
    return result.changes === 1;
  }

  cancel(id: string, ownerId: string): boolean {
    const result = this.sql
      .prepare(
        "UPDATE scheduled_dispatches SET status='cancelled', updated_at=? WHERE id=? AND owner_id=? AND status IN ('scheduled','ready')"
      )
      .run(this.now(), id, ownerId);
    return result.changes === 1;
  }
}
