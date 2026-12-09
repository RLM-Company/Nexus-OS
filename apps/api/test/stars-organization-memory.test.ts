import type {
  IdentityContext,
  OrganizationMembership,
  OrganizationMemoryCreate,
  OrganizationMemoryEntry,
  OrganizationMemoryPage,
  SharedOrganizationMemoryPage,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore, IdentityStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { ProjectAutomationPrivacy } from "../src/project-automation-privacy.js";

const config: StarsOrganizationInput = {
  name: "Holding",
  autonomy: "A2",
  departments: [
    { id: "a", name: "A", parent_id: null, autonomy: "A2" },
    { id: "b", name: "B", parent_id: null, autonomy: "A2" }
  ],
  participants: [{ id: "p", name: "Employee", kind: "human", autonomy: "A2" }],
  assignments: [
    {
      id: "pa",
      participant_id: "p",
      department_id: "a",
      manager_assignment_id: null,
      role: "executor",
      title: "Finance A",
      autonomy: "A2"
    },
    {
      id: "pb",
      participant_id: "p",
      department_id: "b",
      manager_assignment_id: null,
      role: "executor",
      title: "Finance B",
      autonomy: "A2"
    }
  ]
};
it("isolates corporate knowledge by organization and assignment, and grants only explicit active memberships", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const identities = new IdentityStore(db.sqlite);
    for (const id of ["alice", "bob", "carol"]) identities.registerActor(id, id, "owner");
    const store = new StarsOrgStore(db.sqlite);
    const account = (id: string): IdentityContext => ({
      owner_id: id,
      actor_id: id,
      actor_kind: "owner",
      assurance: "local",
      session_id: "test",
      authenticated_at: "2026-12-09T00:00:00.000Z",
      expires_at: "2099-12-09T00:00:00.000Z"
    });
    let identity = account("alice");
    registerStarsMissionRoutes({
      app,
      store: { get: () => null, list: () => [], save: (value: unknown) => value } as never,
      orgStore: store,
      identityFor: () => identity
    });
    const org = store.createOrganization("alice", "alice", "memory", config);
    const other = store.createOrganization("alice", "alice", "other", config);
    const base = (scope: string) => "/api/v1/stars/organizations/" + encodeURIComponent(scope);
    const url = base(org.team_scope) + "/memory";
    const mine = "/api/v1/stars/organization-memberships";
    const invite = (assignment_id: string, scope = org.team_scope) =>
      app.inject({
        method: "POST",
        url: base(scope) + "/members",
        payload: { account_id: "bob", assignment_id, expected_version: 1 }
      });
    const a = (await invite("pa")).json<OrganizationMembership>();
    const b = (await invite("pb")).json<OrganizationMembership>();
    const foreign = (await invite("pa", other.team_scope)).json<OrganizationMembership>();
    const input: OrganizationMemoryCreate = {
      client_request_id: "memory",
      scope: { kind: "assignment", assignment_id: "pa" },
      kind: "decision",
      title: "Policy",
      content: "Review expenses",
      shared_membership_ids: [],
      expected_organization_version: 1
    };
    const create = (body: OrganizationMemoryCreate) =>
      app.inject({ method: "POST", url, payload: body });
    expect((await create({ ...input, shared_membership_ids: [a.id] })).statusCode).toBe(409);
    identity = account("bob");
    for (const m of [a, b, foreign])
      expect(
        (
          await app.inject({
            method: "POST",
            url: mine + "/" + m.id + "/accept",
            payload: { confirm: true }
          })
        ).statusCode
      ).toBe(200);
    identity = account("alice");
    expect((await create({ ...input, shared_membership_ids: [b.id] })).statusCode).toBe(409);
    expect((await create({ ...input, shared_membership_ids: [foreign.id] })).statusCode).toBe(409);
    expect((await create({ ...input, content: "password=not-a-real-password" })).statusCode).toBe(
      409
    );
    const privateEntry = (await create(input)).json<OrganizationMemoryEntry>();
    expect(privateEntry.provenance.kind).toBe("owner_recorded");
    const shared = { ...input, client_request_id: "shared", shared_membership_ids: [a.id] };
    const response = await create(shared);
    expect(response.statusCode).toBe(200);
    const entry = response.json<OrganizationMemoryEntry>();
    expect((await create(shared)).json<OrganizationMemoryEntry>()).toEqual(entry);
    expect((await create({ ...shared, title: "Different" })).statusCode).toBe(409);
    expect(
      (await app.inject(base(other.team_scope) + "/memory")).json<OrganizationMemoryPage>().items
    ).toEqual([]);
    const memberUrl = (id: string) => mine + "/" + id + "/memory";
    identity = account("bob");
    expect((await app.inject(url)).statusCode).toBe(404);
    const visible = (await app.inject(memberUrl(a.id))).json<SharedOrganizationMemoryPage>();
    expect(visible.items.map((e) => e.id)).toEqual([entry.id]);
    expect(visible.items[0]).not.toHaveProperty("shared_membership_ids");
    expect(visible.items[0]).not.toHaveProperty("updated_by");
    expect((await app.inject(memberUrl(b.id))).json<SharedOrganizationMemoryPage>().items).toEqual(
      []
    );
    expect(
      (await app.inject(memberUrl(foreign.id))).json<SharedOrganizationMemoryPage>().items
    ).toEqual([]);
    identity = account("carol");
    expect((await app.inject(memberUrl(a.id))).statusCode).toBe(404);
    identity = account("alice");
    const update = {
      expected_version: 1,
      expected_organization_version: 1,
      kind: "decision",
      title: "Revised",
      content: "Review updated expenses",
      shared_membership_ids: []
    };
    const edit = () => app.inject({ method: "PUT", url: url + "/" + entry.id, payload: update });
    const revised = await edit();
    expect(revised.statusCode).toBe(200);
    expect(revised.json<OrganizationMemoryEntry>().version).toBe(2);
    expect((await edit()).statusCode).toBe(409);
    identity = account("bob");
    expect((await app.inject(memberUrl(a.id))).json<SharedOrganizationMemoryPage>().items).toEqual(
      []
    );
    identity = account("alice");
    expect(
      (
        await app.inject({
          method: "PUT",
          url: url + "/" + entry.id,
          payload: { ...update, expected_version: 2, shared_membership_ids: [a.id] }
        })
      ).statusCode
    ).toBe(200);
    store.replaceOrganization(org.team_scope, "alice", "alice", 1, {
      ...config,
      name: "New holding"
    });
    identity = account("bob");
    expect((await app.inject(memberUrl(a.id))).statusCode).toBe(404);
    identity = account("alice");
    const retained = (await app.inject(url)).json<OrganizationMemoryPage>();
    expect(retained.items.map((e) => e.id).sort()).toEqual([privateEntry.id, entry.id].sort());
    expect(retained.items.every((e) => e.shared_membership_ids.length === 0)).toBe(true);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: url + "/" + privateEntry.id,
          payload: { expected_version: 1, expected_organization_version: 2 }
        })
      ).statusCode
    ).toBe(200);
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
      )
      .run("alice", at, at);
    expect((await app.inject(url)).statusCode).toBe(423);
    const privacy = new ProjectAutomationPrivacy(db.sqlite);
    expect((await privacy.export("alice")).records.stars_organization_memory).toHaveLength(1);
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id=?")
      .run("alice");
    await privacy.delete("alice", 1);
    expect(db.sqlite.prepare("SELECT id FROM stars_organization_memory").all()).toEqual([]);
    expect(
      db.sqlite.prepare("SELECT memory_id FROM stars_organization_memory_grants").all()
    ).toEqual([]);
  } finally {
    await app.close();
    db.close();
  }
});
