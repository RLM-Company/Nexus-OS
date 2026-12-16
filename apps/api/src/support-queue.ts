import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type SupportChannel = "site" | "email" | "telegram";
type Category = "technical" | "billing" | "account" | "privacy" | "other";
type Create = {
  client_request_id: string;
  subject: string;
  category: Category;
  message: string;
};
type Ticket = {
  id: string;
  owner_id: string;
  channel: SupportChannel;
  client_request_id: string;
  subject: string;
  category: Category;
  status: "open" | "closed";
  version: number;
  created_at: string;
  updated_at: string;
  priority: "low" | "normal" | "high" | "urgent";
  assigned_to: string | null;
};
export type SupportTriage = {
  priority?: "low" | "normal" | "high" | "urgent";
  assigned_to?: string | null;
};
export type SupportListFilters = {
  status?: "open" | "closed";
  priority?: "low" | "normal" | "high" | "urgent";
  assigned_to?: string;
  unassigned?: boolean;
};
export class SupportConflict extends Error {}

export function configuredSupportEscalationMinutes(env: NodeJS.ProcessEnv): number | null {
  const value = env.KOSMORA_SUPPORT_ESCALATION_MINUTES;
  if (value === undefined || value === "") return null;
  if (!/^[1-9][0-9]{0,4}$/u.test(value) || Number(value) > 43200)
    throw Error("SUPPORT_ESCALATION_CONFIG_INVALID");
  return Number(value);
}
const hasUnsupportedControl = (value: string) =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159);
  });
const validText = (value: string, max: number) =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= max &&
  !hasUnsupportedControl(value);
const validSubject = (value: string) =>
  validText(value, 160) && !value.includes("\r") && !value.includes("\n") && !value.includes("\t");

export class SupportQueue {
  constructor(private readonly sqlite: DatabaseSync) {}

  private transaction<T>(fn: () => T): T {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  active(owner: string): boolean {
    return !this.sqlite
      .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
      .get(owner);
  }

  private requireActive(owner: string): void {
    if (!this.active(owner)) throw new SupportConflict("SUPPORT_OWNER_FENCED");
  }

  private ticket(id: string): Ticket | undefined {
    return this.sqlite.prepare("SELECT * FROM kosmora_support_tickets WHERE id=?").get(id) as
      Ticket | undefined;
  }

  private view(ticket: Ticket, admin = false) {
    const messages = this.sqlite
      .prepare(
        "SELECT author_kind,message,created_at,sequence FROM kosmora_support_messages WHERE ticket_id=? ORDER BY sequence"
      )
      .all(ticket.id);
    return {
      id: ticket.id,
      ...(admin ? { owner_id: ticket.owner_id } : {}),
      channel: ticket.channel,
      subject: ticket.subject,
      category: ticket.category,
      status: ticket.status,
      version: ticket.version,
      created_at: ticket.created_at,
      updated_at: ticket.updated_at,
      priority: ticket.priority,
      ...(admin ? { assigned_to: ticket.assigned_to } : {}),
      messages,
      ...(admin
        ? {
            events: this.sqlite
              .prepare(
                "SELECT actor_id,event_type,from_value,to_value,version,created_at FROM kosmora_support_ticket_events WHERE ticket_id=? ORDER BY version,created_at,id"
              )
              .all(ticket.id),
            escalations: this.sqlite
              .prepare(
                "SELECT id,waiting_sequence,waiting_since,threshold_minutes,created_at FROM kosmora_support_escalations WHERE ticket_id=? ORDER BY waiting_sequence"
              )
              .all(ticket.id)
          }
        : {})
    };
  }

  get(owner: string, id: string, admin = false) {
    const ticket = this.ticket(id);
    if (!ticket || (!admin && ticket.owner_id !== owner) || !this.active(ticket.owner_id))
      throw new SupportConflict("SUPPORT_NOT_FOUND");
    return this.view(ticket, admin);
  }

  list(owner: string, admin = false, before?: string, filters: SupportListFilters = {}) {
    this.requireActive(owner);
    const rows = this.sqlite
      .prepare(
        `SELECT t.id,t.owner_id,t.channel,t.subject,t.category,t.status,t.version,
          t.created_at,t.updated_at,t.priority,t.assigned_to
         FROM kosmora_support_tickets t
         WHERE (?=1 OR t.owner_id=?)
         AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l
           WHERE l.owner_id=t.owner_id AND l.state<>'active')
         AND (? IS NULL OR (t.updated_at,t.id) <
           (SELECT cursor.updated_at,cursor.id FROM kosmora_support_tickets cursor WHERE cursor.id=?
             AND (?=1 OR cursor.owner_id=?)
             AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle cl
               WHERE cl.owner_id=cursor.owner_id AND cl.state<>'active')))
         AND (? IS NULL OR t.status=?)
         AND (? IS NULL OR t.priority=?)
         AND (? IS NULL OR t.assigned_to=?)
         AND (?=0 OR t.assigned_to IS NULL)
         ORDER BY t.updated_at DESC,t.id DESC LIMIT 51`
      )
      .all(
        admin ? 1 : 0,
        owner,
        before ?? null,
        before ?? null,
        admin ? 1 : 0,
        owner,
        admin ? (filters.status ?? null) : null,
        admin ? (filters.status ?? null) : null,
        admin ? (filters.priority ?? null) : null,
        admin ? (filters.priority ?? null) : null,
        admin ? (filters.assigned_to ?? null) : null,
        admin ? (filters.assigned_to ?? null) : null,
        admin && filters.unassigned ? 1 : 0
      );
    return {
      items: rows.slice(0, 50).map((row) => {
        const copy = { ...row };
        if (!admin) {
          delete copy.owner_id;
          delete copy.assigned_to;
        }
        return copy;
      }),
      next_cursor: rows.length > 50 ? String(rows[49]?.id) : null
    };
  }

  /** Operational threshold, not a contractual SLA. Only the MFA admin route calls this. */
  operations(actor: string, thresholdMinutes: number, now = Date.now()) {
    this.requireActive(actor);
    if (!Number.isSafeInteger(thresholdMinutes) || thresholdMinutes < 1 || thresholdMinutes > 43200)
      throw new SupportConflict("SUPPORT_INVALID_INPUT");
    const cutoff = new Date(now - thresholdMinutes * 60000).toISOString();
    const rows = this.sqlite
      .prepare(
        `WITH waiting AS (
          SELECT t.id,t.priority,t.assigned_to,t.status,t.channel,
            (SELECT MIN(m.created_at) FROM kosmora_support_messages m
             WHERE m.ticket_id=t.id AND m.author_kind='owner'
             AND m.sequence > COALESCE((SELECT MAX(r.sequence)
               FROM kosmora_support_messages r
               WHERE r.ticket_id=t.id AND r.author_kind='support'),0)) AS waiting_since
          FROM kosmora_support_tickets t
          WHERE NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l
            WHERE l.owner_id=t.owner_id AND l.state<>'active')
        )
        SELECT channel,priority,status,COUNT(*) AS tickets,
          SUM(CASE WHEN status='open' AND waiting_since IS NOT NULL THEN 1 ELSE 0 END) AS waiting,
          SUM(CASE WHEN status='open' AND waiting_since<=? THEN 1 ELSE 0 END) AS overdue,
          SUM(CASE WHEN status='open' AND assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned
        FROM waiting GROUP BY channel,priority,status ORDER BY channel,priority,status`
      )
      .all(cutoff);
    return {
      threshold_minutes: thresholdMinutes,
      as_of: new Date(now).toISOString(),
      groups: rows
    };
  }

  /** One durable internal alert per unanswered interval, never a customer message. */
  escalateOverdue(thresholdMinutes: number, now = Date.now(), limit = 50): number {
    if (
      !Number.isSafeInteger(thresholdMinutes) ||
      thresholdMinutes < 1 ||
      thresholdMinutes > 43200 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new SupportConflict("SUPPORT_INVALID_INPUT");
    const at = new Date(now).toISOString();
    const cutoff = new Date(now - thresholdMinutes * 60000).toISOString();
    return this.transaction(() => {
      const candidates = this.sqlite
        .prepare(
          `SELECT t.id AS ticket_id,m.sequence AS waiting_sequence,m.created_at AS waiting_since
           FROM kosmora_support_tickets t
           JOIN kosmora_support_messages m ON m.ticket_id=t.id AND m.sequence=(
             SELECT MIN(o.sequence) FROM kosmora_support_messages o
             WHERE o.ticket_id=t.id AND o.author_kind='owner'
             AND o.sequence>COALESCE((SELECT MAX(r.sequence)
               FROM kosmora_support_messages r
               WHERE r.ticket_id=t.id AND r.author_kind='support'),0))
           WHERE t.status='open' AND m.created_at<=?
             AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l
               WHERE l.owner_id=t.owner_id AND l.state<>'active')
             AND NOT EXISTS (SELECT 1 FROM kosmora_support_escalations e
               WHERE e.ticket_id=t.id AND e.waiting_sequence=m.sequence)
           ORDER BY m.created_at,t.id LIMIT ?`
        )
        .all(cutoff, limit) as Array<{
        ticket_id: string;
        waiting_sequence: number;
        waiting_since: string;
      }>;
      const insert = this.sqlite.prepare(
        `INSERT INTO kosmora_support_escalations
         (id,ticket_id,waiting_sequence,waiting_since,threshold_minutes,created_at)
         VALUES(?,?,?,?,?,?)`
      );
      for (const row of candidates)
        insert.run(
          randomUUID(),
          row.ticket_id,
          row.waiting_sequence,
          row.waiting_since,
          thresholdMinutes,
          at
        );
      return candidates.length;
    });
  }

  summary(actor: string) {
    this.requireActive(actor);
    const row = this.sqlite
      .prepare(
        `SELECT COUNT(*) AS open,
          SUM(CASE WHEN assigned_to IS NULL THEN 1 ELSE 0 END) AS unassigned,
          SUM(CASE WHEN priority='urgent' THEN 1 ELSE 0 END) AS urgent,
          SUM(CASE WHEN assigned_to=? THEN 1 ELSE 0 END) AS assigned_to_me
         FROM kosmora_support_tickets WHERE status='open'
         AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l
           WHERE l.owner_id=kosmora_support_tickets.owner_id AND l.state<>'active')`
      )
      .get(actor) as { open: number; unassigned: number; urgent: number; assigned_to_me: number };
    return {
      open: Number(row.open ?? 0),
      unassigned: Number(row.unassigned ?? 0),
      urgent: Number(row.urgent ?? 0),
      assigned_to_me: Number(row.assigned_to_me ?? 0)
    };
  }

  adminNotifications(actor: string) {
    this.requireActive(actor);
    const rows = this.sqlite
      .prepare(
        `WITH events AS (
          SELECT id,ticket_id,actor_id,event_type,to_value,created_at
          FROM kosmora_support_ticket_events
          UNION ALL
          SELECT id,ticket_id,NULL,'waiting_escalated',NULL,created_at
          FROM kosmora_support_escalations
        )
        SELECT e.id AS event_id,e.event_type,e.to_value,e.created_at,
          t.id AS ticket_id,t.subject,t.status,t.priority
         FROM events e
         JOIN kosmora_support_tickets t ON t.id=e.ticket_id
         WHERE (e.actor_id IS NULL OR e.actor_id<>?)
         AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l
           WHERE l.owner_id=t.owner_id AND l.state<>'active')
         AND (e.event_type IN ('created','waiting_escalated')
           OR (e.event_type='assignment_changed' AND e.to_value=?)
           OR (e.event_type='priority_changed' AND e.to_value='urgent'))
         ORDER BY e.created_at DESC,e.id DESC LIMIT 100`
      )
      .all(actor, actor) as Array<{
      event_id: string;
      event_type: string;
      to_value: string | null;
      created_at: string;
      ticket_id: string;
      subject: string;
      status: string;
      priority: string;
    }>;
    const read = this.sqlite.prepare(
      "SELECT 1 FROM notification_reads WHERE owner_id=? AND event_key=?"
    );
    const items = rows.map((row) => {
      const id = "support-admin:" + row.event_id;
      const title =
        row.event_type === "created"
          ? "Новая заявка в поддержку"
          : row.event_type === "assignment_changed"
            ? "Заявка назначена вам"
            : row.event_type === "waiting_escalated"
              ? "Превышен порог ожидания ответа"
              : "Срочная заявка в поддержке";
      return {
        id,
        ticket_id: row.ticket_id,
        event_type: row.event_type,
        subject: row.subject,
        status: row.status,
        priority: row.priority,
        title,
        href: "/",
        occurred_at: row.created_at,
        read: Boolean(read.get(actor, id))
      };
    });
    return { items, unread: items.filter((item) => !item.read).length };
  }

  markAdminNotifications(actor: string, ids: string[]) {
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 100 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || !/^support-admin:[a-f0-9-]{36}$/u.test(id))
    )
      throw new SupportConflict("SUPPORT_INVALID_INPUT");
    return this.transaction(() => {
      this.requireActive(actor);
      const allowed = new Set(this.adminNotifications(actor).items.map((item) => item.id));
      if (ids.some((id) => !allowed.has(id))) throw new SupportConflict("SUPPORT_NOT_FOUND");
      const insert = this.sqlite.prepare(
        "INSERT OR IGNORE INTO notification_reads(owner_id,event_key,read_at) VALUES(?,?,?)"
      );
      let marked = 0;
      for (const id of ids)
        marked += Number(insert.run(actor, id, new Date().toISOString()).changes);
      return marked;
    });
  }

  triage(
    actor: string,
    id: string,
    expectedVersion: number,
    input: SupportTriage,
    allowedAssignees: readonly string[]
  ) {
    const keys = Object.keys(input);
    if (
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1 ||
      keys.length === 0 ||
      keys.some((key) => !["priority", "assigned_to"].includes(key)) ||
      (input.priority !== undefined &&
        !["low", "normal", "high", "urgent"].includes(input.priority)) ||
      (input.assigned_to !== undefined &&
        input.assigned_to !== null &&
        !allowedAssignees.includes(input.assigned_to))
    )
      throw new SupportConflict("SUPPORT_INVALID_INPUT");
    return this.transaction(() => {
      this.requireActive(actor);
      const ticket = this.ticket(id);
      if (!ticket || !this.active(ticket.owner_id)) throw new SupportConflict("SUPPORT_NOT_FOUND");
      if (ticket.version !== expectedVersion || ticket.status !== "open")
        throw new SupportConflict("SUPPORT_VERSION_CONFLICT");
      const priority = input.priority ?? ticket.priority;
      const assignedTo = input.assigned_to === undefined ? ticket.assigned_to : input.assigned_to;
      const priorityChanged = priority !== ticket.priority;
      const assignmentChanged = assignedTo !== ticket.assigned_to;
      if (!priorityChanged && !assignmentChanged) return this.view(ticket, true);
      const version = ticket.version + 1;
      if (version > 100) throw new SupportConflict("SUPPORT_MESSAGE_LIMIT");
      const at = new Date().toISOString();
      this.sqlite
        .prepare(
          "UPDATE kosmora_support_tickets SET priority=?,assigned_to=?,version=?,updated_at=? WHERE id=?"
        )
        .run(priority, assignedTo, version, at, id);
      const event = this.sqlite.prepare(
        "INSERT INTO kosmora_support_ticket_events(id,ticket_id,actor_id,event_type,from_value,to_value,version,created_at) VALUES(?,?,?,?,?,?,?,?)"
      );
      if (priorityChanged)
        event.run(
          randomUUID(),
          id,
          actor,
          "priority_changed",
          ticket.priority,
          priority,
          version,
          at
        );
      if (assignmentChanged)
        event.run(
          randomUUID(),
          id,
          actor,
          "assignment_changed",
          ticket.assigned_to,
          assignedTo,
          version,
          at
        );
      return this.view(this.ticket(id)!, true);
    });
  }

  /** External channel callers must establish a verified owner binding and
   * current consent. HTTP clients cannot choose a channel on the site route. */
  create(owner: string, channel: SupportChannel, input: Create, assertBinding?: () => void) {
    if (
      !["site", "email", "telegram"].includes(channel) ||
      !/^[A-Za-z0-9_-]{12,128}$/u.test(input.client_request_id) ||
      !validSubject(input.subject) ||
      !validText(input.message, 4000) ||
      !["technical", "billing", "account", "privacy", "other"].includes(input.category)
    )
      throw new SupportConflict("SUPPORT_INVALID_INPUT");
    return this.transaction(() => {
      this.requireActive(owner);
      assertBinding?.();
      const prior = this.sqlite
        .prepare(
          "SELECT * FROM kosmora_support_tickets WHERE owner_id=? AND channel=? AND client_request_id=?"
        )
        .get(owner, channel, input.client_request_id) as Ticket | undefined;
      if (prior) {
        const first = this.sqlite
          .prepare("SELECT message FROM kosmora_support_messages WHERE ticket_id=? AND sequence=1")
          .get(prior.id);
        if (
          prior.subject !== input.subject ||
          prior.category !== input.category ||
          first?.message !== input.message
        )
          throw new SupportConflict("SUPPORT_REQUEST_CONFLICT");
        return this.view(prior);
      }
      const at = new Date().toISOString();
      const recent = this.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM kosmora_support_tickets WHERE owner_id=? AND created_at>=?"
        )
        .get(owner, new Date(Date.now() - 86400000).toISOString());
      const opened = this.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM kosmora_support_tickets WHERE owner_id=? AND status='open'"
        )
        .get(owner);
      if (Number(recent?.n) >= 10 || Number(opened?.n) >= 20)
        throw new SupportConflict("SUPPORT_QUEUE_LIMIT");
      const id = randomUUID();
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_support_tickets
           (id,owner_id,channel,client_request_id,subject,category,status,version,created_at,updated_at,channel_consent_generation)
           VALUES(?,?,?,?,?,?,'open',1,?,?,
             (SELECT generation FROM kosmora_support_channel_consent WHERE owner_id=? AND channel=?))`
        )
        .run(
          id,
          owner,
          channel,
          input.client_request_id,
          input.subject,
          input.category,
          at,
          at,
          owner,
          channel
        );
      const messageId = randomUUID();
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_support_messages
           (id,ticket_id,author_id,author_kind,message,created_at,sequence)
           VALUES(?,?,?,'owner',?,?,1)`
        )
        .run(messageId, id, owner, input.message, at);
      this.sqlite
        .prepare(
          "INSERT INTO kosmora_support_ticket_events(id,ticket_id,actor_id,event_type,from_value,to_value,version,created_at) VALUES(?,?,?,'created',NULL,?,1,?)"
        )
        .run(randomUUID(), id, owner, input.category, at);
      return this.view(this.ticket(id)!);
    });
  }

  respond(
    actor: string,
    id: string,
    version: number,
    message: string,
    admin = false,
    close = false
  ) {
    if (
      !validText(message, 4000) ||
      !Number.isSafeInteger(version) ||
      version < 1 ||
      (close && !admin)
    )
      throw new SupportConflict("SUPPORT_INVALID_INPUT");
    return this.transaction(() => {
      this.requireActive(actor);
      const ticket = this.ticket(id);
      if (!ticket || (!admin && ticket.owner_id !== actor) || !this.active(ticket.owner_id))
        throw new SupportConflict("SUPPORT_NOT_FOUND");
      if (ticket.version !== version || ticket.status !== "open")
        throw new SupportConflict("SUPPORT_VERSION_CONFLICT");
      if (ticket.version >= 100) throw new SupportConflict("SUPPORT_MESSAGE_LIMIT");
      const at = new Date().toISOString();
      const messageId = randomUUID();
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_support_messages
           (id,ticket_id,author_id,author_kind,message,created_at,sequence) VALUES(?,?,?,?,?,?,?)`
        )
        .run(messageId, id, actor, admin ? "support" : "owner", message, at, version + 1);
      const nextStatus = close ? "closed" : "open";
      this.sqlite
        .prepare("UPDATE kosmora_support_tickets SET version=?,status=?,updated_at=? WHERE id=?")
        .run(version + 1, nextStatus, at, id);
      this.sqlite
        .prepare(
          "INSERT INTO kosmora_support_ticket_events(id,ticket_id,actor_id,event_type,from_value,to_value,version,created_at) VALUES(?,?,?,?,?,?,?,?)"
        )
        .run(
          randomUUID(),
          id,
          actor,
          "reply_added",
          ticket.status,
          admin ? "support" : "owner",
          version + 1,
          at
        );
      if (ticket.status !== nextStatus)
        this.sqlite
          .prepare(
            "INSERT INTO kosmora_support_ticket_events(id,ticket_id,actor_id,event_type,from_value,to_value,version,created_at) VALUES(?,?,?,?,?,?,?,?)"
          )
          .run(
            randomUUID(),
            id,
            actor,
            "status_changed",
            ticket.status,
            nextStatus,
            version + 1,
            at
          );
      if (admin && ticket.channel !== "site")
        this.sqlite
          .prepare(
            `INSERT INTO kosmora_support_delivery_outbox
             (id,ticket_id,message_id,owner_id,channel,state,attempts,version,next_attempt_at,
              cancel_requested,created_at,updated_at)
             VALUES(?,?,?,?,?,'pending',0,1,?,0,?,?)`
          )
          .run(randomUUID(), id, messageId, ticket.owner_id, ticket.channel, at, at, at);
      return this.view(this.ticket(id)!, admin);
    });
  }
}
