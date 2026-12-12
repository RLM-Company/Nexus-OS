import type {
  IdentityContext,
  StarsOrganization,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";

it("keeps the team graph owner-scoped, versioned and inert; rejects foreign, cyclic and stale updates", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    let identity = {
      owner_id: "alice",
      actor_id: "alice",
      actor_kind: "owner",
      assurance: "local",
      session_id: "canvas-test",
      authenticated_at: "2026-12-11T00:00:00Z",
      expires_at: "2099-12-11T00:00:00Z"
    } as IdentityContext;
    registerStarsMissionRoutes({
      app,
      store: { get: () => null, list: () => [], save: (value: unknown) => value } as never,
      orgStore: new StarsOrgStore(db.sqlite),
      identityFor: () => identity
    });
    const configuration: StarsOrganizationInput = {
      name: "Canvas",
      autonomy: "A2",
      departments: [{ id: "dept", name: "Team", parent_id: null, autonomy: "A2" }],
      participants: ["a", "b"].map((id) => ({ id, name: id, kind: "agent", autonomy: "A2" })),
      assignments: ["a", "b"].map((id) => ({
        id: "job-" + id,
        participant_id: id,
        department_id: "dept",
        title: id,
        manager_assignment_id: null,
        role: "executor",
        autonomy: "A2"
      }))
    };
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/stars/organizations",
      payload: { client_request_id: "canvas", configuration }
    });
    expect(created.statusCode).toBe(201);
    const org = created.json<StarsOrganization>();
    const base = "/api/v1/stars/organizations/" + org.team_scope;
    expect((await app.inject(base + "/canvas")).json()).toMatchObject({
      version: 0,
      organization_version: 1,
      canvas: { nodes: [], edges: [] }
    });
    const body = {
      expected_version: 0,
      expected_organization_version: 1,
      canvas: {
        nodes: [
          { participant_id: "a", x: 200, y: 300, color: "blue", satellite_of: null },
          { participant_id: "b", x: 300, y: 400, color: "ice", satellite_of: "a" }
        ],
        edges: [{ id: "edge", from: "a", to: "b", kind: "chat", label: "Обсуждение" }],
        viewport: { zoom: 1.2, x: 12, y: -18 }
      }
    };
    expect(
      (await app.inject({ method: "PUT", url: base + "/canvas", payload: body })).json()
    ).toMatchObject({ version: 1, canvas: body.canvas });
    expect(
      (await app.inject({ method: "PUT", url: base + "/canvas", payload: body })).statusCode
    ).toBe(409);
    expect((await app.inject(base)).json<StarsOrganization>().version).toBe(1);
    const next = { ...body, expected_version: 1 };
    expect(
      (
        await app.inject({
          method: "PUT",
          url: base + "/canvas",
          payload: {
            ...next,
            canvas: {
              ...body.canvas,
              nodes: [{ ...body.canvas.nodes[0], satellite_of: "b" }, body.canvas.nodes[1]]
            }
          }
        })
      ).statusCode
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: base + "/canvas",
          payload: {
            ...next,
            canvas: {
              ...body.canvas,
              edges: [{ id: "bad", from: "a", to: "foreign", kind: "chat", label: "" }]
            }
          }
        })
      ).statusCode
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: base + "/canvas",
          payload: {
            ...next,
            canvas: { ...body.canvas, viewport: { ...body.canvas.viewport, zoom: 900 } }
          }
        })
      ).statusCode
    ).toBe(400);
    expect((await app.inject(base + "/canvas")).json()).toMatchObject({ version: 1 });
    const revised = await app.inject({
      method: "PUT",
      url: base,
      payload: { expected_version: 1, configuration: { ...configuration, name: "Changed" } }
    });
    expect(revised.statusCode).toBe(200);
    expect(
      (await app.inject({ method: "PUT", url: base + "/canvas", payload: next })).statusCode
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: base + "/canvas",
          payload: { ...next, expected_organization_version: 2 }
        })
      ).statusCode
    ).toBe(200);
    identity = { ...identity, owner_id: "bob", actor_id: "bob" };
    expect((await app.inject(base + "/canvas")).statusCode).toBe(404);
    expect(
      (await app.inject({ method: "PUT", url: base + "/canvas", payload: next })).statusCode
    ).toBe(404);
    identity = { ...identity, owner_id: "alice", actor_id: "other" };
    expect((await app.inject(base + "/canvas")).statusCode).toBe(403);
    identity = { ...identity, actor_id: "alice" };
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('alice',1,'quiescing','test',?,?)"
      )
      .run(new Date().toISOString(), new Date().toISOString());
    expect((await app.inject(base + "/canvas")).statusCode).toBe(423);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: base + "/canvas",
          payload: { ...next, expected_version: 2, expected_organization_version: 2 }
        })
      ).statusCode
    ).toBe(423);
  } finally {
    await app.close();
    db.close();
  }
});
