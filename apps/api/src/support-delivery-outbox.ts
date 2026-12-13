import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ExternalSupportChannel } from "./support-channel-intake.js";

export type SupportDeliveryRequest = {
  channel: ExternalSupportChannel;
  recipient: string;
  subject: string;
  message: string;
  idempotency_key: string;
  attempt: number;
};
export type SupportDeliveryOutcome =
  | { status: "sent"; provider_message_id: string }
  | { status: "retryable"; code: string }
  | { status: "uncertain"; code: string }
  | { status: "failed"; code: string };
export interface SupportDeliveryAdapter {
  /** Deduplicate idempotency_key where the provider supports it. Return
   * retryable only when non-acceptance is certain; ambiguous outcomes must
   * return uncertain and are never automatically retried. */
  send(input: SupportDeliveryRequest): Promise<SupportDeliveryOutcome>;
}
export type SupportDeliveryAdapters = Partial<
  Record<ExternalSupportChannel, SupportDeliveryAdapter>
>;
type Claim = {
  id: string;
  ticket_id: string;
  owner_id: string;
  channel: ExternalSupportChannel;
  attempts: number;
  version: number;
  claim_token: string;
  recipient: string;
  subject: string;
  message: string;
};
type StoredRow = {
  id: string;
  ticket_id: string;
  owner_id: string;
  channel: ExternalSupportChannel;
  attempts: number;
  version: number;
  cancel_requested: number;
  subject: string;
  message: string;
  email: string | null;
  telegram_id: string | null;
  verified_at: string | null;
  principal_sha256: string | null;
  consent_generation: string | null;
  ticket_generation: string | null;
  lifecycle_state: string | null;
};
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const principal = (row: StoredRow): string | null => {
  if (!row.verified_at) return null;
  if (row.channel === "email") {
    const value = row.email?.toLowerCase();
    return value && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value) ? value : null;
  }
  return row.telegram_id && /^[1-9][0-9]{0,19}$/u.test(row.telegram_id) ? row.telegram_id : null;
};
const safeCode = (value: string) => (/^[A-Z0-9_]{1,64}$/u.test(value) ? value : "PROVIDER_ERROR");

export class SupportDeliveryOutbox {
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly adapters: SupportDeliveryAdapters = {},
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly maxAttempts = 5
  ) {}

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

  private row(id: string): StoredRow | undefined {
    return this.sqlite
      .prepare(
        `SELECT o.id,o.ticket_id,o.owner_id,o.channel,o.attempts,o.version,o.cancel_requested,
          t.subject,m.message,a.email,a.telegram_id,a.verified_at,c.principal_sha256,
          c.generation AS consent_generation,t.channel_consent_generation AS ticket_generation,
          l.state AS lifecycle_state
         FROM kosmora_support_delivery_outbox o
         JOIN kosmora_support_tickets t ON t.id=o.ticket_id
         JOIN kosmora_support_messages m ON m.id=o.message_id
         LEFT JOIN auth_accounts a ON a.owner_id=o.owner_id
         LEFT JOIN kosmora_support_channel_consent c
           ON c.owner_id=o.owner_id AND c.channel=o.channel
         LEFT JOIN kosmora_owner_data_lifecycle l ON l.owner_id=o.owner_id
         WHERE o.id=?`
      )
      .get(id) as StoredRow | undefined;
  }

  private recipient(row: StoredRow): string | null {
    if (row.lifecycle_state && row.lifecycle_state !== "active") return null;
    if (!row.ticket_generation || row.ticket_generation !== row.consent_generation) return null;
    const value = principal(row);
    return value && row.principal_sha256 === digest(value) ? value : null;
  }

  private cancel(id: string, code: string, token?: string): boolean {
    const at = this.now();
    const result = this.sqlite
      .prepare(
        `UPDATE kosmora_support_delivery_outbox SET state='cancelled',last_error_code=?,
          claim_token=NULL,claimed_until=NULL,version=version+1,updated_at=?
         WHERE id=? AND state IN ('pending','retry','sending')
         AND (? IS NULL OR claim_token=?)`
      )
      .run(code, at, id, token ?? null, token ?? null);
    return Number(result.changes) === 1;
  }

  private claimDue(channel: ExternalSupportChannel): Claim | null {
    return this.transaction(() => {
      const at = this.now();
      // A process may have died after a provider accepted a request. Never
      // replay an expired sending lease automatically; reconcile it first.
      this.sqlite
        .prepare(
          `UPDATE kosmora_support_delivery_outbox SET state='uncertain',
            last_error_code='DELIVERY_LEASE_EXPIRED',claim_token=NULL,claimed_until=NULL,
            version=version+1,updated_at=?
           WHERE state='sending' AND claimed_until<=?
           AND owner_id NOT IN (SELECT owner_id FROM kosmora_owner_data_lifecycle WHERE state<>'active')`
        )
        .run(at, at);
      const candidates = this.sqlite
        .prepare(
          `SELECT id FROM kosmora_support_delivery_outbox
           WHERE channel=? AND state IN ('pending','retry') AND next_attempt_at<=?
           AND owner_id NOT IN (SELECT owner_id FROM kosmora_owner_data_lifecycle WHERE state<>'active')
           ORDER BY created_at,id LIMIT 25`
        )
        .all(channel, at) as Array<{ id: string }>;
      for (const candidate of candidates) {
        const row = this.row(candidate.id);
        if (!row || row.cancel_requested) {
          this.cancel(candidate.id, "DELIVERY_CANCEL_REQUESTED");
          continue;
        }
        const recipient = this.recipient(row);
        if (!recipient) {
          this.cancel(candidate.id, "DELIVERY_CONSENT_OR_IDENTITY_REVOKED");
          continue;
        }
        const token = randomUUID();
        const until = new Date(Date.parse(at) + 60_000).toISOString();
        const updated = this.sqlite
          .prepare(
            `UPDATE kosmora_support_delivery_outbox SET state='sending',attempts=attempts+1,
              version=version+1,claim_token=?,claimed_until=?,updated_at=?
             WHERE id=? AND state IN ('pending','retry') AND cancel_requested=0`
          )
          .run(token, until, at, candidate.id);
        if (Number(updated.changes) !== 1) continue;
        return {
          id: row.id,
          ticket_id: row.ticket_id,
          owner_id: row.owner_id,
          channel: row.channel,
          attempts: row.attempts + 1,
          version: row.version + 1,
          claim_token: token,
          recipient,
          subject: row.subject,
          message: row.message
        };
      }
      return null;
    });
  }

  private stillAuthorized(claim: Claim): boolean {
    const row = this.row(claim.id);
    if (
      !row ||
      row.cancel_requested ||
      row.owner_id !== claim.owner_id ||
      row.channel !== claim.channel ||
      (row.lifecycle_state && row.lifecycle_state !== "active") ||
      this.recipient(row) !== claim.recipient
    )
      return false;
    const state = this.sqlite
      .prepare("SELECT state,claim_token FROM kosmora_support_delivery_outbox WHERE id=?")
      .get(claim.id) as { state: string; claim_token: string | null } | undefined;
    return state?.state === "sending" && state.claim_token === claim.claim_token;
  }

  private finish(claim: Claim, outcome: SupportDeliveryOutcome): boolean {
    return this.transaction(() => {
      const current = this.sqlite
        .prepare(
          `SELECT o.state,o.claim_token,o.cancel_requested,o.attempts,l.state AS owner_state
           FROM kosmora_support_delivery_outbox o
           LEFT JOIN kosmora_owner_data_lifecycle l ON l.owner_id=o.owner_id
           WHERE o.id=?`
        )
        .get(claim.id) as
        | {
            state: string;
            claim_token: string | null;
            cancel_requested: number;
            attempts: number;
            owner_state: string | null;
          }
        | undefined;
      if (!current || current.state !== "sending" || current.claim_token !== claim.claim_token)
        return false;
      const at = this.now();
      if (outcome.status === "sent") {
        if (
          typeof outcome.provider_message_id !== "string" ||
          !outcome.provider_message_id ||
          outcome.provider_message_id.length > 160
        )
          throw Error("INVALID_PROVIDER_RECEIPT");
        this.sqlite
          .prepare(
            `UPDATE kosmora_support_delivery_outbox SET state='sent',provider_message_id=?,
              last_error_code=NULL,claim_token=NULL,claimed_until=NULL,version=version+1,updated_at=?
             WHERE id=? AND claim_token=?`
          )
          .run(outcome.provider_message_id, at, claim.id, claim.claim_token);
        return true;
      }
      if (outcome.status === "uncertain") {
        this.sqlite
          .prepare(
            `UPDATE kosmora_support_delivery_outbox SET state='uncertain',last_error_code=?,
              claim_token=NULL,claimed_until=NULL,version=version+1,updated_at=?
             WHERE id=? AND claim_token=?`
          )
          .run(safeCode(outcome.code), at, claim.id, claim.claim_token);
        return true;
      }
      if (
        current.cancel_requested ||
        (current.owner_state !== null && current.owner_state !== "active")
      ) {
        this.cancel(claim.id, "DELIVERY_OWNER_FENCED", claim.claim_token);
        return true;
      }
      if (outcome.status === "retryable" && current.attempts < this.maxAttempts) {
        const delay = Math.min(3_600_000, 30_000 * 2 ** Math.max(0, current.attempts - 1));
        this.sqlite
          .prepare(
            `UPDATE kosmora_support_delivery_outbox SET state='retry',last_error_code=?,
              next_attempt_at=?,claim_token=NULL,claimed_until=NULL,version=version+1,updated_at=?
             WHERE id=? AND claim_token=?`
          )
          .run(
            safeCode(outcome.code),
            new Date(Date.parse(at) + delay).toISOString(),
            at,
            claim.id,
            claim.claim_token
          );
        return true;
      }
      this.sqlite
        .prepare(
          `UPDATE kosmora_support_delivery_outbox SET state='failed',last_error_code=?,
            claim_token=NULL,claimed_until=NULL,version=version+1,updated_at=?
           WHERE id=? AND claim_token=?`
        )
        .run(safeCode(outcome.code), at, claim.id, claim.claim_token);
      return true;
    });
  }

  private readonly inflight = new Map<string, Set<Promise<unknown>>>();

  private async deliverClaim(
    claim: Claim,
    adapter: SupportDeliveryAdapter
  ): Promise<"cancelled" | "sent" | "retry" | "uncertain" | "failed"> {
    if (!this.stillAuthorized(claim)) {
      this.cancel(claim.id, "DELIVERY_CONSENT_OR_IDENTITY_REVOKED", claim.claim_token);
      return "cancelled";
    }
    let outcome: SupportDeliveryOutcome;
    try {
      outcome = await adapter.send({
        channel: claim.channel,
        recipient: claim.recipient,
        subject: claim.subject,
        message: claim.message,
        idempotency_key: claim.id,
        attempt: claim.attempts
      });
    } catch {
      // A thrown transport error may occur after provider acceptance.
      outcome = { status: "uncertain", code: "DELIVERY_TRANSPORT_OUTCOME_UNKNOWN" };
    }
    this.finish(claim, outcome);
    if (outcome.status === "sent") return "sent";
    if (outcome.status === "uncertain") return "uncertain";
    if (outcome.status === "retryable" && claim.attempts < this.maxAttempts) return "retry";
    return "failed";
  }

  async dispatchOne(
    channel: ExternalSupportChannel
  ): Promise<"disabled" | "idle" | "cancelled" | "sent" | "retry" | "uncertain" | "failed"> {
    const adapter = this.adapters[channel];
    if (!adapter) return "disabled";
    const claim = this.claimDue(channel);
    if (!claim) return "idle";
    const pending = this.inflight.get(claim.owner_id) ?? new Set<Promise<unknown>>();
    this.inflight.set(claim.owner_id, pending);
    const task = this.deliverClaim(claim, adapter);
    pending.add(task);
    try {
      return await task;
    } finally {
      pending.delete(task);
      if (pending.size === 0) this.inflight.delete(claim.owner_id);
    }
  }

  /** Called by the owner privacy fence after it prevents new claims. */
  async quiesce(owner: string): Promise<void> {
    await Promise.allSettled([...(this.inflight.get(owner) ?? [])]);
  }

  /** One bounded pass from the canonical automation scheduler. */
  async tick(limit = 4): Promise<number> {
    const bounded = Math.max(1, Math.min(20, Math.floor(limit)));
    const channels: ExternalSupportChannel[] = ["email", "telegram"];
    let processed = 0;
    for (let round = 0; round < bounded; round++) {
      let progress = false;
      for (const channel of channels) {
        const result = await this.dispatchOne(channel);
        if (result !== "disabled" && result !== "idle") {
          processed++;
          progress = true;
        }
      }
      if (!progress) break;
    }
    return processed;
  }

  list(limit = 100) {
    const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
    return this.sqlite
      .prepare(
        `SELECT id,ticket_id,channel,state,attempts,version,next_attempt_at,claimed_until,
          cancel_requested,last_error_code,provider_message_id,created_at,updated_at
         FROM kosmora_support_delivery_outbox ORDER BY updated_at DESC,id DESC LIMIT ?`
      )
      .all(bounded);
  }

  summary() {
    const rows = this.sqlite
      .prepare("SELECT state,COUNT(*) AS count FROM kosmora_support_delivery_outbox GROUP BY state")
      .all() as Array<{ state: string; count: number }>;
    return Object.fromEntries(rows.map((row) => [row.state, Number(row.count)]));
  }

  reconcile(
    id: string,
    expectedVersion: number,
    outcome: "delivered" | "not_delivered",
    providerMessageId?: string
  ) {
    if (
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1 ||
      (outcome === "delivered" &&
        (typeof providerMessageId !== "string" ||
          providerMessageId.length < 1 ||
          providerMessageId.length > 160))
    )
      throw Error("SUPPORT_DELIVERY_INVALID_RECONCILIATION");
    return this.transaction(() => {
      const row = this.sqlite
        .prepare("SELECT state,version FROM kosmora_support_delivery_outbox WHERE id=?")
        .get(id) as { state: string; version: number } | undefined;
      if (!row) throw Error("SUPPORT_DELIVERY_NOT_FOUND");
      if (row.state !== "uncertain" || row.version !== expectedVersion)
        throw Error("SUPPORT_DELIVERY_VERSION_CONFLICT");
      const at = this.now();
      if (outcome === "delivered") {
        this.sqlite
          .prepare(
            `UPDATE kosmora_support_delivery_outbox SET state='sent',provider_message_id=?,
              last_error_code='MANUALLY_RECONCILED',version=version+1,updated_at=?
             WHERE id=? AND version=?`
          )
          .run(providerMessageId!, at, id, expectedVersion);
      } else {
        this.sqlite
          .prepare(
            `UPDATE kosmora_support_delivery_outbox SET state='retry',next_attempt_at=?,
              last_error_code='MANUALLY_CONFIRMED_NOT_DELIVERED',version=version+1,updated_at=?
             WHERE id=? AND version=?`
          )
          .run(at, at, id, expectedVersion);
      }
      return this.sqlite
        .prepare(
          "SELECT id,state,attempts,version,last_error_code,provider_message_id,updated_at FROM kosmora_support_delivery_outbox WHERE id=?"
        )
        .get(id);
    });
  }
}
