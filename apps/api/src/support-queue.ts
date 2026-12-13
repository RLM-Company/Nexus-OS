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
};
export class SupportConflict extends Error {}
const validText = (value: string, max: number) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;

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
      messages
    };
  }

  get(owner: string, id: string, admin = false) {
    const ticket = this.ticket(id);
    if (!ticket || (!admin && ticket.owner_id !== owner) || !this.active(ticket.owner_id))
      throw new SupportConflict("SUPPORT_NOT_FOUND");
    return this.view(ticket, admin);
  }

  list(owner: string, admin = false, before?: string) {
    this.requireActive(owner);
    const rows = this.sqlite
      .prepare(
        `SELECT t.id,t.owner_id,t.channel,t.subject,t.category,t.status,t.version,t.created_at,t.updated_at
         FROM kosmora_support_tickets t
         WHERE (?=1 OR t.owner_id=?)
         AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l
           WHERE l.owner_id=t.owner_id AND l.state<>'active')
         AND (? IS NULL OR t.id<?)
         ORDER BY t.id DESC LIMIT 51`
      )
      .all(admin ? 1 : 0, owner, before ?? null, before ?? null);
    return {
      items: rows.slice(0, 50).map((row) => {
        if (admin) return row;
        const copy = { ...row };
        delete copy.owner_id;
        return copy;
      }),
      next_cursor: rows.length > 50 ? String(rows[49]?.id) : null
    };
  }

  /** Email/Telegram callers must first establish a verified owner binding.
   * Only the site channel is exposed by the HTTP routes in this release. */
  create(owner: string, channel: SupportChannel, input: Create, assertBinding?: () => void) {
    if (
      !["site", "email", "telegram"].includes(channel) ||
      !/^[A-Za-z0-9_-]{12,128}$/u.test(input.client_request_id) ||
      !validText(input.subject, 160) ||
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
           (id,owner_id,channel,client_request_id,subject,category,status,version,created_at,updated_at)
           VALUES(?,?,?,?,?,?,'open',1,?,?)`
        )
        .run(id, owner, channel, input.client_request_id, input.subject, input.category, at, at);
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_support_messages
           (id,ticket_id,author_id,author_kind,message,created_at,sequence)
           VALUES(?,?,?,'owner',?,?,1)`
        )
        .run(randomUUID(), id, owner, input.message, at);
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
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_support_messages
           (id,ticket_id,author_id,author_kind,message,created_at,sequence) VALUES(?,?,?,?,?,?,?)`
        )
        .run(randomUUID(), id, actor, admin ? "support" : "owner", message, at, version + 1);
      this.sqlite
        .prepare("UPDATE kosmora_support_tickets SET version=?,status=?,updated_at=? WHERE id=?")
        .run(version + 1, close ? "closed" : "open", at, id);
      return this.view(this.ticket(id)!, admin);
    });
  }
}
