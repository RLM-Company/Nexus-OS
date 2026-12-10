import type {
  IdentityContext,
  OrganizationMessage,
  OrganizationMessageInput,
  OrganizationMessagePage,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { ProjectAutomationPrivacy } from "../src/project-automation-privacy.js";

const config: StarsOrganizationInput = {
  name: "Holding",
  autonomy: "A2",
  departments: [
    { id: "hq", name: "HQ", parent_id: null, autonomy: "A2" },
    { id: "a", name: "A", parent_id: "hq", autonomy: "A2" },
    { id: "b", name: "B", parent_id: "hq", autonomy: "A2" }
  ],
  participants: [
    { id: "lead", name: "Chief", kind: "agent", autonomy: "A2" },
    { id: "shared", name: "Finance", kind: "agent", autonomy: "A2" },
    { id: "paused", name: "Paused", kind: "agent", autonomy: "A2", status: "paused" }
  ],
  assignments: [
    {
      id: "chief",
      participant_id: "lead",
      department_id: "hq",
      manager_assignment_id: null,
      role: "chief",
      title: "Chief",
      autonomy: "A2"
    },
    {
      id: "finance-a",
      participant_id: "shared",
      department_id: "a",
      manager_assignment_id: "chief",
      role: "executor",
      title: "Finance A",
      autonomy: "A2"
    },
    {
      id: "finance-b",
      participant_id: "shared",
      department_id: "b",
      manager_assignment_id: "chief",
      role: "executor",
      title: "Finance B",
      autonomy: "A2"
    },
    {
      id: "inactive",
      participant_id: "paused",
      department_id: "a",
      manager_assignment_id: "chief",
      role: "executor",
      title: "Inactive",
      autonomy: "A2"
    }
  ]
};

it("records exact scoped audiences, durable idempotency, privacy and trusted authorship", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    let identity = {
      owner_id: "alice",
      actor_id: "alice",
      actor_kind: "owner",
      assurance: "local",
      session_id: "test",
      authenticated_at: "2026-12-09T00:00:00.000Z",
      expires_at: "2099-12-09T00:00:00.000Z"
    } as IdentityContext;
    registerStarsMissionRoutes({
      app,
      store: { get: () => null, list: () => [], save: (value: unknown) => value } as never,
      orgStore: store,
      identityFor: () => identity
    });
    const org = store.createOrganization("alice", "alice", "one", config);
    const other = store.createOrganization("alice", "alice", "two", config);
    const base = (scope: string) =>
      "/api/v1/stars/organizations/" + encodeURIComponent(scope) + "/messages";
    const url = base(org.team_scope);
    const input: OrganizationMessageInput = {
      client_request_id: "direct",
      expected_version: 1,
      target: { kind: "direct", assignment_id: "finance-a" },
      text: "Check A"
    };
    const post = (body: OrganizationMessageInput, destination = url) =>
      app.inject({ method: "POST", url: destination, payload: body });
    const first = await post(input);
    expect(first.statusCode).toBe(200);
    const saved = first.json<OrganizationMessage>();
    expect(saved.author).toEqual({ kind: "owner", actor_id: "alice" });
    expect(saved.recipients.map((r) => r.assignment_id)).toEqual(["finance-a"]);
    expect(saved.delivery_status).toBe("recorded");
    expect(saved.execution_enabled).toBe(false);
    expect((await post(input)).json<OrganizationMessage>()).toEqual(saved);
    expect((await post({ ...input, text: "Changed" })).statusCode).toBe(409);
    expect(
      (
        await post({
          ...input,
          client_request_id: "inactive",
          target: { kind: "direct", assignment_id: "inactive" }
        })
      ).statusCode
    ).toBe(422);
    expect(
      (
        await post({
          ...input,
          client_request_id: "foreign",
          target: { kind: "direct", assignment_id: "unknown" }
        })
      ).statusCode
    ).toBe(422);
    const cases: Array<[OrganizationMessageInput["target"], string[]]> = [
      [{ kind: "group", assignment_ids: ["finance-a", "finance-b"] }, ["finance-a", "finance-b"]],
      [{ kind: "department", department_id: "a" }, ["finance-a"]],
      [{ kind: "broadcast" }, ["chief", "finance-a", "finance-b"]],
      [{ kind: "escalation", assignment_id: "finance-b" }, ["chief"]]
    ];
    for (const [index, [target, recipients]] of cases.entries()) {
      const result = await post({ ...input, target, client_request_id: "case-" + index });
      expect(result.statusCode).toBe(200);
      expect(result.json<OrganizationMessage>().recipients.map((r) => r.assignment_id)).toEqual(
        recipients
      );
    }
    const before = (await app.inject(url)).json<OrganizationMessagePage>();
    expect(before.items).toHaveLength(5);
    expect(
      (await app.inject(base(other.team_scope))).json<OrganizationMessagePage>().items
    ).toEqual([]);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          payload: { ...input, author: { actor_id: "chief" } }
        })
      ).statusCode
    ).toBe(400);
    store.replaceOrganization(org.team_scope, "alice", "alice", 1, { ...config, name: "New" });
    expect((await post({ ...input, client_request_id: "stale" })).statusCode).toBe(409);
    expect((await post(input)).json<OrganizationMessage>()).toEqual(saved);
    identity = { ...identity, actor_id: "lead" };
    expect((await app.inject(url)).statusCode).toBe(403);
    expect((await post(input)).statusCode).toBe(403);
    identity = { ...identity, actor_id: "bob", owner_id: "bob" };
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await post(input)).statusCode).toBe(404);
    identity = { ...identity, actor_id: "alice", owner_id: "alice" };
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
      )
      .run("alice", at, at);
    expect((await app.inject(url)).statusCode).toBe(423);
    expect((await post(input)).statusCode).toBe(423);
    const privacy = new ProjectAutomationPrivacy(db.sqlite);
    const exported = await privacy.export("alice");
    expect(exported.records.stars_organization_messages).toHaveLength(5);
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id=?")
      .run("alice");
    await privacy.delete("alice", 1);
    expect(
      db.sqlite
        .prepare("SELECT sequence FROM stars_organization_messages WHERE owner_id=?")
        .all("alice")
    ).toEqual([]);
  } finally {
    await app.close();
    db.close();
  }
});
