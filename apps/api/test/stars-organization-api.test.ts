import type {
  IdentityContext,
  StarsOrganization,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";

const base = "/api/v1/stars/organizations";
const configuration: StarsOrganizationInput = {
  name: "Business group",
  autonomy: "A5",
  departments: [],
  participants: [],
  assignments: []
};

it("persists separate owner-scoped revisions without granting runtime or human access", async () => {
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
    const create = { client_request_id: "one", configuration };
    const first = await app.inject({ method: "POST", url: base, payload: create });
    expect(first.statusCode).toBe(201);
    const saved = first.json<StarsOrganization & { execution_enabled: boolean }>();
    expect(saved.execution_enabled).toBe(false);
    expect(saved.version).toBe(1);
    expect(saved.changed_by).toBe("alice");
    const url = base + "/" + saved.team_scope;
    expect((await app.inject({ method: "POST", url: base, payload: create })).json()).toEqual(
      saved
    );
    const second = await app.inject({
      method: "POST",
      url: base,
      payload: { ...create, client_request_id: "two" }
    });
    expect(second.statusCode).toBe(201);
    expect(second.json<StarsOrganization>().team_scope).not.toBe(saved.team_scope);
    expect((await app.inject(base)).json<{ items: unknown[] }>().items).toHaveLength(2);
    expect(store.current(saved.team_scope, "alice")).toBeNull();
    expect(store.version(saved.team_scope, "alice", 1)).toBeNull();

    const update = { expected_version: 1, configuration: { ...configuration, name: "Updated" } };
    const updated = await app.inject({ method: "PUT", url, payload: update });
    expect(updated.json<StarsOrganization>().version).toBe(2);
    expect((await app.inject({ method: "PUT", url, payload: update })).statusCode).toBe(409);
    const historical = await app.inject(url + "?version=1");
    expect(historical.json<StarsOrganization>().configuration.name).toBe(configuration.name);
    expect((await app.inject(url)).json<StarsOrganization>().configuration.name).toBe("Updated");
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/stars/missions",
          payload: { client_request_id: "try", team_scope: saved.team_scope, goal: "Run" }
        })
      ).statusCode
    ).toBe(409);

    identity = { ...identity, owner_id: "bob", actor_id: "bob" };
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await app.inject(base)).json<{ items: unknown[] }>().items).toEqual([]);
    expect((await app.inject({ method: "PUT", url, payload: update })).statusCode).toBe(404);
    identity = { ...identity, owner_id: "alice", actor_id: "other" };
    expect((await app.inject(base)).statusCode).toBe(403);
    identity = { ...identity, actor_id: "alice" };

    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
      )
      .run("alice", at, at);
    expect((await app.inject(url)).statusCode).toBe(423);
    expect((await app.inject({ method: "POST", url: base, payload: create })).statusCode).toBe(423);
  } finally {
    await app.close();
    db.close();
  }
});
