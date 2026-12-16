import Fastify from "fastify";
import { IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { registerSupportRoutes } from "../src/support-routes.js";
import { SupportQueue } from "../src/support-queue.js";

it("supports audited priority and assignment with owner isolation and MFA admin routes", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const identities = new IdentityStore(db.sqlite);
    const issue = (owner: string, assurance: "single_factor" | "multi_factor") => {
      identities.registerActor(owner, owner, "owner");
      return identities.resolveSession(
        identities.issueSession({
          ownerId: owner,
          actorId: owner,
          assurance,
          ttlMs: 60000
        }).token
      )!;
    };
    const alice = issue("alice", "single_factor");
    const tech = issue("tech", "multi_factor");
    let identity = alice;
    const origin = "https://fixture.example";
    registerSupportRoutes(app, {
      sqlite: db.sqlite,
      admins: ["tech", "tech-2"],
      escalationMinutes: 60,
      identityStore: identities,
      identityFor: () => identity,
      origin
    });
    const base = "/api/v1/support/tickets";
    const created = await app.inject({
      method: "POST",
      url: base,
      headers: { origin },
      payload: {
        client_request_id: "triage-request-001",
        subject: "Triage fixture",
        category: "technical",
        message: "Please inspect"
      }
    });
    expect(created.statusCode, created.body).toBe(200);
    const ticket = created.json<{ id: string; version: number }>();
    identity = tech;
    const triageUrl = "/api/v1/support-admin/tickets/" + ticket.id + "/triage";
    const updated = await app.inject({
      method: "POST",
      url: triageUrl,
      headers: { origin },
      payload: { expected_version: 1, priority: "urgent", assigned_to: "tech" }
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json()).toMatchObject({
      id: ticket.id,
      priority: "urgent",
      assigned_to: "tech",
      version: 2
    });
    const list = await app.inject({
      url: "/api/v1/support-admin/tickets?priority=urgent&assigned_to=tech"
    });
    expect(list.statusCode).toBe(200);
    expect(list.json<{ items: Array<{ id: string }> }>().items.map((item) => item.id)).toContain(
      ticket.id
    );
    expect((await app.inject({ url: "/api/v1/support-admin/summary" })).json()).toMatchObject({
      open: 1,
      unassigned: 0,
      urgent: 1,
      assigned_to_me: 1
    });
    const adminNotifications = await app.inject({
      url: "/api/v1/support-admin/notifications"
    });
    expect(adminNotifications.json()).toMatchObject({
      unread: 1,
      items: [{ ticket_id: ticket.id, title: "Новая заявка в поддержку" }]
    });
    const adminEventId = adminNotifications.json<{ items: Array<{ id: string }> }>().items[0]!.id;
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/support-admin/notifications/read",
          headers: { origin },
          payload: { ids: [adminEventId] }
        })
      ).json()
    ).toEqual({ marked: 1 });
    expect((await app.inject({ url: "/api/v1/support-admin/agents" })).json()).toEqual({
      items: [{ id: "tech" }, { id: "tech-2" }]
    });
    const operationsUrl = "/api/v1/support-admin/operations?threshold_minutes=1";
    const operations = await app.inject({ url: operationsUrl });
    expect(operations.statusCode, operations.body).toBe(200);
    expect(operations.json()).toMatchObject({
      threshold_minutes: 1,
      escalation_threshold_minutes: 60,
      groups: [
        {
          channel: "site",
          priority: "urgent",
          status: "open",
          tickets: 1,
          waiting: 1,
          overdue: 0,
          unassigned: 0
        }
      ]
    });
    const operationalQueue = new SupportQueue(db.sqlite);
    expect(operationalQueue.operations("tech", 1, Date.now() + 120000).groups).toMatchObject([
      { waiting: 1, overdue: 1 }
    ]);
    identity = alice;
    expect((await app.inject({ url: operationsUrl })).statusCode).toBe(403);
    const ownerView = await app.inject({ url: base + "/" + ticket.id });
    expect(ownerView.json()).toMatchObject({ priority: "urgent" });
    expect(ownerView.body).not.toContain("assigned_to");
    expect(ownerView.body).not.toContain("actor_id");
    identity = identities.resolveSession(
      identities.issueSession({
        ownerId: "tech",
        actorId: "tech",
        assurance: "single_factor",
        ttlMs: 60000
      }).token
    )!;
    expect((await app.inject({ url: "/api/v1/support-admin/summary" })).statusCode).toBe(403);
    expect((await app.inject({ url: operationsUrl })).statusCode).toBe(403);
    identity = tech;
    expect(
      (
        await app.inject({
          method: "POST",
          url: triageUrl,
          headers: { origin },
          payload: { expected_version: 1, assigned_to: "not-an-admin" }
        })
      ).statusCode
    ).toBe(400);
    expect((await app.inject({ url: operationsUrl })).statusCode).toBe(200);
    const queue = new SupportQueue(db.sqlite);
    expect(() => queue.triage("tech", ticket.id, 1, { priority: "low" }, ["tech"])).toThrow(
      "SUPPORT_VERSION_CONFLICT"
    );
  } finally {
    await app.close();
    db.close();
  }
});
