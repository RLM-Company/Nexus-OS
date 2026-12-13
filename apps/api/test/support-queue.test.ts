import Fastify from "fastify";
import { IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { registerSupportRoutes } from "../src/support-routes.js";
import { SupportQueue } from "../src/support-queue.js";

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
