import type {
  IdentityContext,
  OrganizationMembership,
  OrganizationMemberPage,
  OrganizationMemberWorkspace,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore, IdentityStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { ProjectAutomationPrivacy } from "../src/project-automation-privacy.js";

const config: StarsOrganizationInput = {
  name: "Team",
  autonomy: "A2",
  departments: [{ id: "d", name: "Development", parent_id: null, autonomy: "A2" }],
  participants: [
    { id: "human", name: "Human position", kind: "human", autonomy: "A2" },
    { id: "agent", name: "Agent", kind: "agent", autonomy: "A2" },
    { id: "other", name: "Other human", kind: "human", autonomy: "A2" }
  ],
  assignments: [
    {
      id: "a",
      participant_id: "human",
      department_id: "d",
      manager_assignment_id: null,
      role: "executor",
      title: "Employee",
      autonomy: "A2"
    },
    {
      id: "b",
      participant_id: "agent",
      department_id: "d",
      manager_assignment_id: null,
      role: "executor",
      title: "Developer",
      autonomy: "A2"
    },
    {
      id: "c",
      participant_id: "other",
      department_id: "d",
      manager_assignment_id: null,
      role: "executor",
      title: "Other employee",
      autonomy: "A2"
    }
  ]
};
it("binds consent to the target account and exposes only new addressed messages", async () => {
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
    const org = store.createOrganization("alice", "alice", "members", config);
    const other = store.createOrganization("alice", "alice", "other", config);
    const base = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
    const mine = "/api/v1/stars/organization-memberships";
    const invite = (account_id: string, assignment_id = "a") =>
      app.inject({
        method: "POST",
        url: base + "/members",
        payload: { account_id, assignment_id, expected_version: 1 }
      });
    const message = (client_request_id: string, assignment_id: string, text: string) =>
      app.inject({
        method: "POST",
        url: base + "/messages",
        payload: {
          client_request_id,
          expected_version: 1,
          target: { kind: "direct", assignment_id },
          text
        }
      });
    expect((await invite("missing")).statusCode).toBe(404);
    expect((await invite("bob", "b")).statusCode).toBe(404);
    const first = await invite("bob");
    expect(first.statusCode).toBe(200);
    const membership = first.json<OrganizationMembership>();
    expect(membership.status).toBe("invited");
    expect(membership.invited_by).toBe("alice");
    expect((await invite("bob")).json<OrganizationMembership>()).toEqual(membership);
    expect((await invite("carol")).statusCode).toBe(409);
    expect((await message("before", "a", "Old confidential message")).statusCode).toBe(200);
    const link = mine + "/" + membership.id;
    const accept = () =>
      app.inject({ method: "POST", url: link + "/accept", payload: { confirm: true } });
    identity = account("carol");
    expect((await accept()).statusCode).toBe(404);
    expect((await app.inject(mine)).json<OrganizationMemberPage>().items).toEqual([]);
    identity = account("bob");
    expect((await app.inject(mine)).json<OrganizationMemberPage>().items).toEqual([membership]);
    expect((await app.inject(link + "/workspace")).statusCode).toBe(404);
    expect((await app.inject(base)).statusCode).toBe(404);
    expect((await app.inject(base + "/messages")).statusCode).toBe(404);
    const accepted = await accept();
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json<OrganizationMembership>().status).toBe("active");
    expect((await accept()).json<OrganizationMembership>()).toEqual(
      accepted.json<OrganizationMembership>()
    );
    identity = account("alice");
    expect((await message("after", "a", "Only Bob")).statusCode).toBe(200);
    expect((await message("other", "c", "Other position")).statusCode).toBe(200);
    identity = account("bob");
    const workspace = (await app.inject(link + "/workspace")).json<OrganizationMemberWorkspace>();
    expect(workspace.messages.map((m) => m.text)).toEqual(["Only Bob"]);
    expect(workspace.messages[0]).not.toHaveProperty("recipients");
    expect(workspace).not.toHaveProperty("configuration");
    expect(workspace.execution_enabled).toBe(false);
    identity = { ...account("bob"), actor_id: "agent", actor_kind: "agent" };
    expect((await app.inject(link + "/workspace")).statusCode).toBe(403);
    identity = account("alice");
    expect(
      (
        await app.inject({
          method: "DELETE",
          url:
            "/api/v1/stars/organizations/" +
            encodeURIComponent(other.team_scope) +
            "/members/" +
            membership.id
        })
      ).statusCode
    ).toBe(404);
    expect(
      (
        await app.inject({ method: "DELETE", url: base + "/members/" + membership.id })
      ).json<OrganizationMembership>().status
    ).toBe("revoked");
    identity = account("bob");
    expect((await app.inject(link + "/workspace")).statusCode).toBe(404);
    expect((await accept()).statusCode).toBe(404);
    identity = account("alice");
    const again = (await invite("bob")).json<OrganizationMembership>();
    expect(again.id).not.toBe(membership.id);
    identity = account("bob");
    expect(
      (
        await app.inject({
          method: "POST",
          url: mine + "/" + again.id + "/accept",
          payload: { confirm: true }
        })
      ).statusCode
    ).toBe(200);
    identity = account("alice");
    store.replaceOrganization(org.team_scope, "alice", "alice", 1, { ...config, name: "Changed" });
    identity = account("bob");
    expect((await app.inject(mine + "/" + again.id + "/workspace")).statusCode).toBe(404);
    expect((await app.inject(mine)).json<OrganizationMemberPage>().items).toEqual([]);
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
      )
      .run("bob", at, at);
    expect((await app.inject(mine)).statusCode).toBe(423);
    const privacy = new ProjectAutomationPrivacy(db.sqlite);
    expect((await privacy.export("bob")).records.stars_organization_members).toHaveLength(2);
    expect((await privacy.export("bob")).records.stars_organization_messages).toEqual([]);
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id=?")
      .run("bob");
    await privacy.delete("bob", 1);
    expect(
      db.sqlite.prepare("SELECT id FROM stars_organization_members WHERE account_id=?").all("bob")
    ).toEqual([]);
    expect(store.organization(org.team_scope, "alice")?.version).toBe(2);
  } finally {
    await app.close();
    db.close();
  }
});
