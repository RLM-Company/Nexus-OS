import { openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { AccountCorePrivacyAdapter } from "../src/account-settings/privacy/account-core-adapter.js";
import { SupportChannelIntake } from "../src/support-channel-intake.js";
import { SupportQueue } from "../src/support-queue.js";
import { SupportDeliveryOutbox } from "../src/support-delivery-outbox.js";
import type { SupportDeliveryOutcome } from "../src/support-delivery-outbox.js";

it("cancels pending support deliveries at the privacy fence", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO auth_accounts(owner_id,email,password_hash,verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?)"
      )
      .run("alice", "alice@example.test", "fixture-password-hash", at, at, at);
    new SupportChannelIntake(db.sqlite, { email: "d".repeat(64) }).consent("alice", "email", true);
    const queue = new SupportQueue(db.sqlite);
    const ticket = queue.create("alice", "email", {
      client_request_id: "privacy-support-001",
      subject: "Privacy fixture",
      category: "privacy",
      message: "Question"
    });
    queue.respond("tech", ticket.id, 1, "Answer", true);
    const delivery = db.sqlite
      .prepare("SELECT id,state FROM kosmora_support_delivery_outbox")
      .get() as { id: string; state: string };
    expect(delivery.state).toBe("pending");
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('alice',1,'quiescing','privacy-op',?,?)"
      )
      .run(at, at);
    const privacy = new AccountCorePrivacyAdapter(db.sqlite, () => Promise.resolve());
    await expect(privacy.quiesce("alice", 1)).resolves.toMatchObject({
      drained: true,
      fence_epoch: 1
    });
    expect(
      db.sqlite
        .prepare("SELECT state,last_error_code FROM kosmora_support_delivery_outbox WHERE id=?")
        .get(delivery.id)
    ).toMatchObject({ state: "cancelled", last_error_code: "OWNER_PRIVACY_FENCE" });
  } finally {
    db.close();
  }
});

it("fails closed while an outbound support send is still in flight", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO auth_accounts(owner_id,email,password_hash,verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?)"
      )
      .run("alice", "alice@example.test", "fixture-password-hash", at, at, at);
    new SupportChannelIntake(db.sqlite, { email: "e".repeat(64) }).consent("alice", "email", true);
    const queue = new SupportQueue(db.sqlite);
    const ticket = queue.create("alice", "email", {
      client_request_id: "privacy-support-002",
      subject: "Privacy fixture",
      category: "privacy",
      message: "Question"
    });
    queue.respond("tech", ticket.id, 1, "Answer", true);
    db.sqlite
      .prepare(
        "UPDATE kosmora_support_delivery_outbox SET state='sending',claim_token='lease',claimed_until=?"
      )
      .run(new Date(Date.now() + 60000).toISOString());
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('alice',1,'quiescing','privacy-op',?,?)"
      )
      .run(at, at);
    const privacy = new AccountCorePrivacyAdapter(db.sqlite, async () => {});
    await expect(privacy.quiesce("alice", 1)).rejects.toThrow(
      "Support deliveries require verified drain"
    );
    expect(
      db.sqlite.prepare("SELECT state,cancel_requested FROM kosmora_support_delivery_outbox").get()
    ).toMatchObject({ state: "sending", cancel_requested: 1 });
  } finally {
    db.close();
  }
});

it("drains an in-flight adapter without scheduling a retry after the privacy fence", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO auth_accounts(owner_id,email,password_hash,verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?)"
      )
      .run("alice", "alice@example.test", "fixture-password-hash", at, at, at);
    new SupportChannelIntake(db.sqlite, { email: "f".repeat(64) }).consent("alice", "email", true);
    const queue = new SupportQueue(db.sqlite);
    const ticket = queue.create("alice", "email", {
      client_request_id: "privacy-support-003",
      subject: "Privacy drain fixture",
      category: "privacy",
      message: "Question"
    });
    queue.respond("tech", ticket.id, 1, "Answer", true);
    let resolveSend: ((outcome: SupportDeliveryOutcome) => void) | undefined;
    let signalStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const outbox = new SupportDeliveryOutbox(db.sqlite, {
      email: {
        send: () => {
          signalStarted?.();
          return new Promise<SupportDeliveryOutcome>((resolve) => {
            resolveSend = resolve;
          });
        }
      }
    });
    const dispatch = outbox.dispatchOne("email");
    await started;
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('alice',1,'quiescing','privacy-op',?,?)"
      )
      .run(at, at);
    const privacy = new AccountCorePrivacyAdapter(
      db.sqlite,
      () => Promise.resolve(),
      (owner) => outbox.quiesce(owner)
    );
    const quiescing = privacy.quiesce("alice", 1);
    resolveSend?.({ status: "retryable", code: "DEFINITE_PROVIDER_REJECTION" });
    await Promise.all([dispatch, quiescing]);
    expect(
      db.sqlite.prepare("SELECT state,last_error_code FROM kosmora_support_delivery_outbox").get()
    ).toMatchObject({ state: "cancelled", last_error_code: "DELIVERY_OWNER_FENCED" });
  } finally {
    db.close();
  }
});

it("exports and erases support escalation records and their read receipts", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const queue = new SupportQueue(db.sqlite);
    const input = {
      client_request_id: "privacy-escalation-001",
      subject: "Privacy fixture",
      category: "privacy" as const,
      message: "Question"
    };
    const alice = queue.create("alice", "site", input);
    const bob = queue.create("bob", "site", input);
    expect(queue.escalateOverdue(1, Date.now() + 120000)).toBe(2);
    const events = queue.adminNotifications("tech").items;
    const aliceEvent = events.find(
      (item) => item.ticket_id === alice.id && item.event_type === "waiting_escalated"
    )!;
    const bobEvent = events.find(
      (item) => item.ticket_id === bob.id && item.event_type === "waiting_escalated"
    )!;
    expect(queue.markAdminNotifications("tech", [aliceEvent.id, bobEvent.id])).toBe(2);
    const adapter = new AccountCorePrivacyAdapter(db.sqlite, async () => {});
    const exported = await adapter.export("alice");
    expect(exported.records.support_escalations).toMatchObject([{ ticket_id: alice.id }]);
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('alice',1,'deleting','escalation-privacy-op',?,?)"
      )
      .run(at, at);
    expect(queue.adminNotifications("tech").items.some((item) => item.id === aliceEvent.id)).toBe(
      false
    );
    await adapter.delete("alice", 1);
    expect(db.sqlite.prepare("SELECT ticket_id FROM kosmora_support_escalations").all()).toEqual([
      { ticket_id: bob.id }
    ]);
    expect(
      db.sqlite.prepare("SELECT event_key FROM notification_reads WHERE owner_id='tech'").all()
    ).toEqual([{ event_key: bobEvent.id }]);
  } finally {
    db.close();
  }
});
