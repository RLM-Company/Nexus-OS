import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { SupportConflict, SupportQueue } from "./support-queue.js";

export type ExternalSupportChannel = "email" | "telegram";
export type SupportRelayKeys = Partial<Record<ExternalSupportChannel, string>>;
export type RelayEnvelope = {
  sender: string;
  event_id: string;
  sent_at: string;
  subject: string;
  message: string;
};

const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const denied = () => new SupportConflict("SUPPORT_CHANNEL_DENIED");

export function parseSupportRelayKeys(env: NodeJS.ProcessEnv): SupportRelayKeys {
  const result: SupportRelayKeys = {};
  for (const channel of ["email", "telegram"] as const) {
    const value =
      env[
        channel === "email"
          ? "KOSMORA_SUPPORT_EMAIL_RELAY_KEY"
          : "KOSMORA_SUPPORT_TELEGRAM_RELAY_KEY"
      ];
    if (value === undefined) continue;
    if (!/^[a-f0-9]{64}$/u.test(value)) throw Error("INVALID_SUPPORT_RELAY_KEY");
    result[channel] = value;
  }
  if (result.email && result.email === result.telegram) throw Error("INVALID_SUPPORT_RELAY_KEY");
  return result;
}

function canonicalPrincipal(channel: ExternalSupportChannel, value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (channel === "telegram") return /^[1-9][0-9]{0,19}$/u.test(value) ? value : null;
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)
    ? value.toLowerCase()
    : null;
}

/** Signature covers the exact normalized envelope, not arbitrary JSON
 * serialization. Only a trusted relay which independently authenticates
 * the sender may sign. A mail From header alone is never verification. */
export function relaySignature(
  channel: ExternalSupportChannel,
  envelope: RelayEnvelope,
  key: string
) {
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(
      JSON.stringify([
        "kosmora.support-relay.v1",
        channel,
        envelope.sender,
        envelope.event_id,
        envelope.sent_at,
        envelope.subject,
        envelope.message
      ]),
      "utf8"
    )
    .digest("hex");
}

export class SupportChannelIntake {
  private readonly queue: SupportQueue;
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly keys: SupportRelayKeys
  ) {
    this.queue = new SupportQueue(sqlite);
  }

  private principal(owner: string, channel: ExternalSupportChannel): string | null {
    const row = this.sqlite
      .prepare(
        "SELECT email,telegram_id FROM auth_accounts WHERE owner_id=? AND verified_at IS NOT NULL"
      )
      .get(owner);
    return canonicalPrincipal(channel, channel === "email" ? row?.email : row?.telegram_id);
  }

  consent(owner: string, channel: ExternalSupportChannel, enabled: boolean) {
    if (!this.queue.active(owner)) throw denied();
    if (!enabled) {
      this.sqlite
        .prepare("DELETE FROM kosmora_support_channel_consent WHERE owner_id=? AND channel=?")
        .run(owner, channel);
      return { linked: false };
    }
    const principal = this.principal(owner, channel);
    if (!principal) throw denied();
    this.sqlite
      .prepare(
        `INSERT INTO kosmora_support_channel_consent(owner_id,channel,principal_sha256,consented_at,generation)
         VALUES(?,?,?,?,?) ON CONFLICT(owner_id,channel) DO UPDATE SET
         principal_sha256=excluded.principal_sha256,consented_at=excluded.consented_at,
         generation=excluded.generation
         WHERE kosmora_support_channel_consent.principal_sha256<>excluded.principal_sha256
            OR kosmora_support_channel_consent.generation IS NULL`
      )
      .run(owner, channel, hash(principal), new Date().toISOString(), randomUUID());
    return { linked: true };
  }

  status(owner: string, channel: ExternalSupportChannel) {
    const principal = this.principal(owner, channel);
    const row = this.sqlite
      .prepare(
        "SELECT principal_sha256 FROM kosmora_support_channel_consent WHERE owner_id=? AND channel=?"
      )
      .get(owner, channel);
    const linked = Boolean(principal && row?.principal_sha256 === hash(principal));
    return {
      available: Boolean(this.keys[channel] && linked),
      relay_configured: Boolean(this.keys[channel]),
      account_linked: linked,
      live_delivery_verified: false
    };
  }

  ingest(
    channel: ExternalSupportChannel,
    envelope: RelayEnvelope,
    signature: string,
    now = Date.now()
  ) {
    const key = this.keys[channel];
    const sender = canonicalPrincipal(channel, envelope.sender);
    const at = Date.parse(envelope.sent_at);
    if (
      !key ||
      !sender ||
      sender !== envelope.sender ||
      !/^[a-f0-9]{64}$/u.test(signature) ||
      !/^[A-Za-z0-9:_-]{1,128}$/u.test(envelope.event_id) ||
      !Number.isFinite(at) ||
      new Date(at).toISOString() !== envelope.sent_at ||
      Math.abs(now - at) > 300000 ||
      !timingSafeEqual(
        Buffer.from(signature, "hex"),
        Buffer.from(relaySignature(channel, envelope, key), "hex")
      )
    )
      throw denied();
    const account = () =>
      this.sqlite
        .prepare(
          channel === "email"
            ? "SELECT owner_id FROM auth_accounts WHERE email=? AND verified_at IS NOT NULL"
            : "SELECT owner_id FROM auth_accounts WHERE telegram_id=? AND verified_at IS NOT NULL"
        )
        .get(sender)?.owner_id;
    const owner = account();
    if (typeof owner !== "string") throw denied();
    this.queue.create(
      owner,
      channel,
      {
        client_request_id: hash(JSON.stringify([channel, sender, envelope.event_id])),
        subject: envelope.subject,
        category: "other",
        message: envelope.message
      },
      () => {
        const consent = this.sqlite
          .prepare(
            `SELECT principal_sha256,consented_at FROM kosmora_support_channel_consent
             WHERE owner_id=? AND channel=?`
          )
          .get(owner, channel);
        if (
          account() !== owner ||
          !consent ||
          consent.principal_sha256 !== hash(sender) ||
          String(consent.consented_at) > envelope.sent_at
        )
          throw denied();
      }
    );
    return { accepted: true };
  }
}
