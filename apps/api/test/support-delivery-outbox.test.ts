import { openDatabase, runMigrations } from "@cosmora/db";
import { expect, it, vi } from "vitest";
import { SupportChannelIntake } from "../src/support-channel-intake.js";
import {
  SupportDeliveryOutbox,
  type SupportDeliveryRequest
} from "../src/support-delivery-outbox.js";
import { SupportQueue } from "../src/support-queue.js";

const emailKey = "c".repeat(64);
const fixture = async () => {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const at = new Date().toISOString();
  db.sqlite
    .prepare(
      "INSERT INTO auth_accounts(owner_id,email,password_hash,verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?)"
    )
    .run("alice", "alice@example.test", "fixture-password-hash", at, at, at);
  const intake = new SupportChannelIntake(db.sqlite, { email: emailKey });
  intake.consent("alice", "email", true);
  return { db, intake, queue: new SupportQueue(db.sqlite) };
};
const createExternalTicket = (queue: SupportQueue, id: string) =>
  queue.create("alice", "email", {
    client_request_id: id,
    subject: "External support fixture",
    category: "technical",
    message: "Need help"
  });

it("delivers external support replies through an idempotent adapter contract", async () => {
  const { db, queue } = await fixture();
  try {
    const ticket = createExternalTicket(queue, "external-ticket-001");
    queue.respond("tech", ticket.id, 1, "We have an answer", true);
    const pending = db.sqlite
      .prepare("SELECT id,state FROM kosmora_support_delivery_outbox")
      .get() as { id: string; state: string };
    expect(pending.state).toBe("pending");
    const requests: SupportDeliveryRequest[] = [];
    const adapter = {
      send: vi.fn((request: SupportDeliveryRequest) => {
        requests.push(request);
        return Promise.resolve({
          status: "sent" as const,
          provider_message_id: "provider-message-1"
        });
      })
    };
    const outbox = new SupportDeliveryOutbox(db.sqlite, { email: adapter });
    expect(await outbox.dispatchOne("email")).toBe("sent");
    expect(adapter.send).toHaveBeenCalledTimes(1);
    expect(requests[0]).toMatchObject({
      channel: "email",
      recipient: "alice@example.test",
      subject: "External support fixture",
      message: "We have an answer",
      idempotency_key: pending.id,
      attempt: 1
    });
    expect(await outbox.dispatchOne("email")).toBe("idle");
    expect(outbox.list()[0]).toMatchObject({
      id: pending.id,
      state: "sent",
      provider_message_id: "provider-message-1"
    });
  } finally {
    db.close();
  }
});

it("never retries ambiguous delivery automatically and requires explicit reconciliation", async () => {
  const { db, queue, intake } = await fixture();
  try {
    const ticket = createExternalTicket(queue, "external-ticket-002");
    queue.respond("tech", ticket.id, 1, "Potentially delivered", true);
    let calls = 0;
    const adapter = {
      send: vi.fn(() => {
        calls += 1;
        if (calls === 1)
          return Promise.reject(Error("network timeout after provider acceptance"));
        return Promise.resolve({
          status: "sent" as const,
          provider_message_id: "provider-message-2"
        });
      })
    };
    const outbox = new SupportDeliveryOutbox(db.sqlite, { email: adapter });
    expect(await outbox.dispatchOne("email")).toBe("uncertain");
    expect(await outbox.dispatchOne("email")).toBe("idle");
    expect(calls).toBe(1);
    let row = outbox.list()[0] as { id: string; state: string; version: number };
    expect(row.state).toBe("uncertain");
    const reconciled = outbox.reconcile(row.id, row.version, "not_delivered") as {
      state: string;
      version: number;
    };
    expect(reconciled).toMatchObject({ state: "retry", version: row.version + 1 });
    expect(await outbox.dispatchOne("email")).toBe("sent");
    expect(calls).toBe(2);
    row = outbox.list()[0] as typeof row;
    expect(row.state).toBe("sent");

    const revoked = createExternalTicket(queue, "external-ticket-003");
    queue.respond("tech", revoked.id, 1, "Do not deliver after revocation", true);
    intake.consent("alice", "email", false);
    const before = calls;
    expect(await outbox.dispatchOne("email")).toBe("idle");
    expect(calls).toBe(before);
    expect(outbox.list()[0]).toMatchObject({ state: "cancelled" });
  } finally {
    db.close();
  }
});

it("never delivers an old ticket to a newly linked recipient or revived consent", async () => {
  const { db, queue, intake } = await fixture();
  try {
    const old = createExternalTicket(queue, "external-ticket-old");
    queue.respond("tech", old.id, 1, "Private old reply", true);
    intake.consent("alice", "email", false);
    intake.consent("alice", "email", true);
    const rebound = createExternalTicket(queue, "external-ticket-rebound");
    queue.respond("tech", rebound.id, 1, "Private previous address", true);
    db.sqlite
      .prepare("UPDATE auth_accounts SET email=? WHERE owner_id=?")
      .run("new@example.test", "alice");
    intake.consent("alice", "email", true);
    const fresh = createExternalTicket(queue, "external-ticket-fresh");
    queue.respond("tech", fresh.id, 1, "New reply", true);
    const send = vi.fn((request: SupportDeliveryRequest) =>
      Promise.resolve({
        status: "sent" as const,
        provider_message_id: request.idempotency_key
      })
    );
    const outbox = new SupportDeliveryOutbox(db.sqlite, { email: { send } });
    expect(await outbox.dispatchOne("email")).toBe("sent");
    expect(await outbox.dispatchOne("email")).toBe("idle");
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      recipient: "new@example.test",
      message: "New reply"
    });
    expect(outbox.summary()).toEqual({ cancelled: 2, sent: 1 });
  } finally {
    db.close();
  }
});
