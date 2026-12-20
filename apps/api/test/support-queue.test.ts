import Fastify from "fastify";
import { IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { registerSupportRoutes } from "../src/support-routes.js";
import { configuredSupportEscalationMinutes, SupportQueue } from "../src/support-queue.js";

it("isolates website tickets, requires live admin MFA, and prevents stale replies", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const store = new IdentityStore(db.sqlite);
    const issue = (owner: string, assurance: "single_factor" | "multi_factor") => {
      store.registerActor(owner, owner, "owner");
      return store.resolveSession(
        store.issueSession({ ownerId: owner, actorId: owner, assurance, ttlMs: 60000 }).token
      )!;
    };
    const alice = issue("alice", "single_factor");
    const bob = issue("bob", "single_factor");
    const admin = issue("tech", "multi_factor");
    let identity = alice;
    const origin = "https://fixture.example";
    registerSupportRoutes(app, {
      sqlite: db.sqlite,
      admins: ["tech"],
      identityStore: store,
      identityFor: () => identity,
      origin
    });
    const payload = {
      client_request_id: "request-first",
      subject: "Fixture issue",
      category: "technical",
      message: "Fixture message"
    };
    const base = "/api/v1/support/tickets";
    const created = await app.inject({ method: "POST", url: base, headers: { origin }, payload });
    expect(created.statusCode, created.body).toBe(200);
    const ticket = created.json<{ id: string; version: number }>();
    expect(ticket.version).toBe(1);
    const duplicate = await app.inject({ method: "POST", url: base, headers: { origin }, payload });
    expect(duplicate.json<{ id: string }>().id).toBe(ticket.id);
    identity = bob;
    expect((await app.inject({ url: base + "/" + ticket.id })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/v1/support-admin/tickets" })).statusCode).toBe(403);
    identity = admin;
    const url = "/api/v1/support-admin/tickets/" + ticket.id + "/reply";
    const reply = { expected_version: 1, message: "Fixture answer", close: true };
    expect((await app.inject({ method: "POST", url, payload: reply })).statusCode).toBe(403);
    const answered = await app.inject({ method: "POST", url, headers: { origin }, payload: reply });
    expect(answered.statusCode, answered.body).toBe(200);
    expect(answered.json()).toMatchObject({ status: "closed", version: 2 });
    expect(
      (await app.inject({ method: "POST", url, headers: { origin }, payload: reply })).statusCode
    ).toBe(409);
    identity = alice;
    const read = await app.inject({ url: base + "/" + ticket.id });
    expect(read.json()).toMatchObject({
      status: "closed",
      messages: [{ author_kind: "owner" }, { author_kind: "support" }]
    });
    expect(read.body).not.toContain('"author_id"');
    expect(read.body).not.toContain('"owner_id"');
    identity = admin;
    db.sqlite
      .prepare("UPDATE identity_sessions SET status='revoked' WHERE session_id=?")
      .run(admin.session_id);
    expect((await app.inject({ url: "/api/v1/support-admin/tickets" })).statusCode).toBe(403);
  } finally {
    await app.close();
    db.close();
  }
});

it("deduplicates verified internal channel imports without accepting a client-selected channel", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const queue = new SupportQueue(db.sqlite);
    const input = {
      client_request_id: "fixture-message",
      category: "account" as const,
      subject: "Fixture",
      message: "Fixture body"
    };
    const email = queue.create("alice", "email", input);
    const telegram = queue.create("alice", "telegram", input);
    expect(email.id).not.toBe(telegram.id);
    expect(queue.create("alice", "email", input).id).toBe(email.id);
    expect(() => queue.create("alice", "email", { ...input, message: "changed" })).toThrow(
      "SUPPORT_REQUEST_CONFLICT"
    );
    expect(queue.list("bob").items).toEqual([]);
    expect(queue.list("alice").items).toHaveLength(2);
  } finally {
    db.close();
  }
});

it("isolates pagination cursors and measures each active waiting interval", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const queue = new SupportQueue(db.sqlite);
    const input = {
      client_request_id: "operations-fixture",
      category: "technical" as const,
      subject: "Operations fixture",
      message: "Question"
    };
    const alice = queue.create("alice", "site", input);
    const bob = queue.create("bob", "site", input);
    const start = "2026-01-01T00:00:00.000Z";
    const now = Date.parse(start);
    db.sqlite
      .prepare("UPDATE kosmora_support_tickets SET updated_at=? WHERE id=?")
      .run(start, alice.id);
    db.sqlite
      .prepare("UPDATE kosmora_support_tickets SET updated_at=? WHERE id=?")
      .run(new Date(now + 1000).toISOString(), bob.id);
    expect(queue.list("alice", false, bob.id).items).toEqual([]);
    expect(queue.list("tech", true, bob.id).items).toMatchObject([{ id: alice.id }]);
    db.sqlite
      .prepare("UPDATE kosmora_support_messages SET created_at=? WHERE ticket_id=?")
      .run(start, alice.id);
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('bob',1,'quiescing','operations-fence',?,?)"
      )
      .run(start, start);
    expect(queue.list("tech", true, bob.id).items).toEqual([]);
    expect(queue.operations("tech", 1, now + 59999).groups).toMatchObject([
      { tickets: 1, waiting: 1, overdue: 0 }
    ]);
    expect(queue.operations("tech", 1, now + 60000).groups).toMatchObject([
      { tickets: 1, waiting: 1, overdue: 1 }
    ]);
    queue.respond("tech", alice.id, 1, "Answer", true);
    expect(queue.operations("tech", 1, now + 60000).groups).toMatchObject([
      { tickets: 1, waiting: 0, overdue: 0 }
    ]);
    queue.respond("alice", alice.id, 2, "Follow-up");
    db.sqlite
      .prepare("UPDATE kosmora_support_messages SET created_at=? WHERE ticket_id=? AND sequence=3")
      .run(new Date(now + 120000).toISOString(), alice.id);
    expect(queue.operations("tech", 1, now + 179999).groups).toMatchObject([
      { tickets: 1, waiting: 1, overdue: 0 }
    ]);
    expect(queue.operations("tech", 1, now + 180000).groups).toMatchObject([
      { tickets: 1, waiting: 1, overdue: 1 }
    ]);
    queue.respond("tech", alice.id, 3, "Resolved", true, true);
    expect(queue.operations("tech", 1, now + 180000).groups).toMatchObject([
      { tickets: 1, status: "closed", waiting: 0, overdue: 0 }
    ]);
    expect(() => queue.operations("tech", 0)).toThrow("SUPPORT_INVALID_INPUT");
    expect(() => queue.operations("tech", 43201)).toThrow("SUPPORT_INVALID_INPUT");
    expect(() => queue.operations("bob", 1)).toThrow("SUPPORT_OWNER_FENCED");
  } finally {
    db.close();
  }
});

it("escalates an unanswered interval exactly once, without altering the ticket", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const queue = new SupportQueue(db.sqlite);
    const input = {
      client_request_id: "escalation-fixture",
      category: "technical" as const,
      subject: "Escalation fixture",
      message: "Question"
    };
    const ticket = queue.create("alice", "site", input);
    const fenced = queue.create("bob", "site", input);
    const closed = queue.create("carol", "site", input);
    queue.respond("tech", closed.id, 1, "Closed", true, true);
    const start = "2026-01-01T00:00:00.000Z";
    const now = Date.parse(start);
    db.sqlite
      .prepare("UPDATE kosmora_support_messages SET created_at=? WHERE sequence=1")
      .run(start);
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('bob',1,'quiescing','escalation-fence',?,?)"
      )
      .run(start, start);
    expect(queue.escalateOverdue(1, now + 59999)).toBe(0);
    expect(queue.escalateOverdue(1, now + 60000)).toBe(1);
    expect(new SupportQueue(db.sqlite).escalateOverdue(1, now + 120000)).toBe(0);
    expect(queue.get("alice", ticket.id)).toMatchObject({ version: 1, priority: "normal" });
    expect(queue.get("alice", ticket.id)).not.toHaveProperty("escalations");
    expect(queue.get("tech", ticket.id, true)).toMatchObject({
      escalations: [{ waiting_sequence: 1, threshold_minutes: 1 }]
    });
    const event = queue
      .adminNotifications("tech")
      .items.find((item) => item.event_type === "waiting_escalated")!;
    expect(event.ticket_id).toBe(ticket.id);
    expect(queue.markAdminNotifications("tech", [event.id])).toBe(1);
    expect(queue.markAdminNotifications("tech", [event.id])).toBe(0);
    expect(queue.adminNotifications("tech-2").items).toContainEqual(
      expect.objectContaining({ id: event.id, read: false })
    );
    expect(
      queue.adminNotifications("tech").items.some((item) => item.ticket_id === fenced.id)
    ).toBe(false);
    queue.respond("tech", ticket.id, 1, "Answer", true);
    expect(queue.escalateOverdue(1, now + 120000)).toBe(0);
    queue.respond("alice", ticket.id, 2, "Follow-up");
    db.sqlite
      .prepare("UPDATE kosmora_support_messages SET created_at=? WHERE ticket_id=? AND sequence=3")
      .run(new Date(now + 120000).toISOString(), ticket.id);
    expect(queue.escalateOverdue(1, now + 180000)).toBe(1);
    expect(queue.get("tech", ticket.id, true)).toMatchObject({
      escalations: [{ waiting_sequence: 1 }, { waiting_sequence: 3 }]
    });
    expect(queue.escalateOverdue(1, now + 180000)).toBe(0);
    expect(() => queue.escalateOverdue(0)).toThrow("SUPPORT_INVALID_INPUT");
    expect(() => queue.escalateOverdue(1, now, 101)).toThrow("SUPPORT_INVALID_INPUT");
  } finally {
    db.close();
  }
});

it("requires an explicit valid operational escalation threshold", () => {
  expect(configuredSupportEscalationMinutes({})).toBeNull();
  expect(configuredSupportEscalationMinutes({ KOSMORA_SUPPORT_ESCALATION_MINUTES: "60" })).toBe(60);
  for (const value of ["0", "43201", "1.5", "NaN", " 60", "-1"])
    expect(() =>
      configuredSupportEscalationMinutes({ KOSMORA_SUPPORT_ESCALATION_MINUTES: value })
    ).toThrow("SUPPORT_ESCALATION_CONFIG_INVALID");
});

it("drains overdue tickets in bounded oldest-first batches", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const queue = new SupportQueue(db.sqlite);
    const input = {
      client_request_id: "batch-escalation-001",
      category: "technical" as const,
      subject: "Batch fixture",
      message: "Question"
    };
    const first = queue.create("alice", "site", input);
    const second = queue.create("bob", "site", input);
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const setTime = db.sqlite.prepare(
      "UPDATE kosmora_support_messages SET created_at=? WHERE ticket_id=?"
    );
    setTime.run(new Date(now).toISOString(), first.id);
    setTime.run(new Date(now + 1000).toISOString(), second.id);
    expect(queue.escalateOverdue(1, now + 120000, 1)).toBe(1);
    expect(queue.get("tech", first.id, true)).toMatchObject({
      escalations: [{ waiting_sequence: 1 }]
    });
    expect(queue.get("tech", second.id, true)).toMatchObject({ escalations: [] });
    expect(queue.escalateOverdue(1, now + 120000, 1)).toBe(1);
    expect(queue.escalateOverdue(1, now + 120000, 1)).toBe(0);
  } finally {
    db.close();
  }
});
