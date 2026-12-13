import { openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { AccountCorePrivacyAdapter } from "../src/account-settings/privacy/account-core-adapter.js";
import { SupportChannelIntake } from "../src/support-channel-intake.js";
import { SupportQueue } from "../src/support-queue.js";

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
    new SupportChannelIntake(db.sqlite, { email: "d".repeat(64) }).consent(
      "alice",
      "email",
      true
    );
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
    new SupportChannelIntake(db.sqlite, { email: "e".repeat(64) }).consent(
      "alice",
      "email",
      true
    );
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
      db.sqlite
        .prepare("SELECT state,cancel_requested FROM kosmora_support_delivery_outbox")
        .get()
    ).toMatchObject({ state: "sending", cancel_requested: 1 });
  } finally {
    db.close();
  }
});
