import Fastify from "fastify";
import { IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { registerSupportRoutes } from "../src/support-routes.js";
import {
  parseSupportRelayKeys,
  relaySignature,
  SupportChannelIntake
} from "../src/support-channel-intake.js";

const emailKey = "a".repeat(64);
const telegramKey = "b".repeat(64);
const keys = { email: emailKey, telegram: telegramKey };
const fixture = async () => {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const now = new Date().toISOString();
  db.sqlite
    .prepare(
      "INSERT INTO auth_accounts(owner_id,email,telegram_id,verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?)"
    )
    .run("alice", "alice@example.test", "12345", now, now, now);
  return db;
};

it("accepts only signed, consented current senders and deduplicates event IDs", async () => {
  const db = await fixture();
  try {
    const intake = new SupportChannelIntake(db.sqlite, keys);
    intake.consent("alice", "email", true);
    const envelope = {
      sender: "alice@example.test",
      event_id: "provider-message-1",
      sent_at: new Date().toISOString(),
      subject: "Fixture",
      message: "Authenticated message"
    };
    const sign = (body = envelope) => relaySignature("email", body, emailKey);
    expect(() => intake.ingest("email", envelope, telegramKey)).toThrow("SUPPORT_CHANNEL_DENIED");
    expect(() => intake.ingest("email", { ...envelope, message: "tampered" }, sign())).toThrow(
      "SUPPORT_CHANNEL_DENIED"
    );
    expect(intake.ingest("email", envelope, sign())).toEqual({ accepted: true });
    expect(intake.ingest("email", envelope, sign())).toEqual({ accepted: true });
    expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_support_tickets").get()?.n).toBe(1);
    const changed = { ...envelope, message: "conflicting replay" };
    expect(() => intake.ingest("email", changed, sign(changed))).toThrow(
      "SUPPORT_REQUEST_CONFLICT"
    );
    expect(() => intake.ingest("email", envelope, sign(), Date.now() + 600000)).toThrow(
      "SUPPORT_CHANNEL_DENIED"
    );
    intake.consent("alice", "email", false);
    expect(() => intake.ingest("email", envelope, sign())).toThrow("SUPPORT_CHANNEL_DENIED");
    intake.consent("alice", "email", true);
    db.sqlite
      .prepare("UPDATE auth_accounts SET email=? WHERE owner_id=?")
      .run("new@example.test", "alice");
    expect(intake.status("alice", "email").account_linked).toBe(false);
    const next = { ...envelope, sender: "new@example.test", event_id: "new-event" };
    expect(() => intake.ingest("email", next, sign(next))).toThrow("SUPPORT_CHANNEL_DENIED");
  } finally {
    db.close();
  }
});

it("requires current MFA for consent and a separate Telegram relay signature", async () => {
  const db = await fixture();
  const app = Fastify();
  try {
    const identities = new IdentityStore(db.sqlite);
    identities.registerActor("alice", "alice", "owner");
    const issue = (assurance: "single_factor" | "multi_factor") =>
      identities.resolveSession(
        identities.issueSession({
          ownerId: "alice",
          actorId: "alice",
          assurance,
          ttlMs: 60000
        }).token
      )!;
    let identity = issue("single_factor");
    const origin = "https://fixture.example";
    registerSupportRoutes(app, {
      sqlite: db.sqlite,
      admins: [],
      identityStore: identities,
      identityFor: () => identity,
      relayKeys: keys,
      origin
    });
    const url = "/api/v1/support/channels/telegram/consent";
    const consent = () =>
      app.inject({ method: "POST", url, headers: { origin }, payload: { enabled: true } });
    expect((await consent()).statusCode).toBe(403);
    identity = issue("multi_factor");
    expect((await consent()).statusCode).toBe(200);
    const envelope = {
      sender: "12345",
      event_id: "telegram-1",
      sent_at: new Date().toISOString(),
      subject: "Telegram fixture",
      message: "Fixture"
    };
    const relay = (signature: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/support/relay/telegram",
        headers: { "x-kosmora-support-signature": signature },
        payload: envelope
      });
    expect((await relay(relaySignature("telegram", envelope, emailKey))).statusCode).toBe(403);
    const accepted = await relay(relaySignature("telegram", envelope, telegramKey));
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json()).toEqual({ accepted: true });
    db.sqlite
      .prepare("UPDATE identity_sessions SET status='revoked' WHERE session_id=?")
      .run(identity.session_id);
    expect((await consent()).statusCode).toBe(403);
    expect(parseSupportRelayKeys({ KOSMORA_SUPPORT_EMAIL_RELAY_KEY: emailKey })).toEqual({
      email: emailKey
    });
    expect(() =>
      parseSupportRelayKeys({
        KOSMORA_SUPPORT_EMAIL_RELAY_KEY: emailKey,
        KOSMORA_SUPPORT_TELEGRAM_RELAY_KEY: emailKey
      })
    ).toThrow("INVALID_SUPPORT_RELAY_KEY");
  } finally {
    await app.close();
    db.close();
  }
});
