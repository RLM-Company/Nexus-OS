import type { IdentityContext } from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";

const apps: FastifyInstance[] = [];
const dbs: Array<ReturnType<typeof openDatabase>> = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});

const owner = "owner-1";
const identity = (actorId: string): IdentityContext =>
  ({
    owner_id: owner,
    actor_id: actorId,
    actor_kind: actorId === owner ? "owner" : "agent",
    assurance: "local",
    session_id: "test",
    authenticated_at: "2026-12-08T00:00:00.000Z"
  }) as IdentityContext;

const node = (
  id: string,
  role: string,
  manager_id: string | null,
  zones: string[],
  projects: string[],
  agent_config?: Record<string, unknown>
) => ({
  id,
  role,
  manager_id,
  responsibility_zones: zones,
  project_ids: projects,
  status: "active",
  effective_from: "2026-12-08T00:00:00.000Z",
  ...(agent_config ? { agent_config } : {})
});

const setup = async () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const app = Fastify();
  apps.push(app);
  let currentActor = owner;
  registerStarsMissionRoutes({
    app,
    store: { get: () => null, list: () => [], save: (v: unknown) => v } as never,
    orgStore: new StarsOrgStore(db.sqlite),
    identityFor: () => identity(currentActor)
  });
  return {
    app,
    db,
    as: (actorId: string) => {
      currentActor = actorId;
    }
  };
};

const send = (app: FastifyInstance, url: string, body?: unknown) =>
  app.inject({
    method: body === undefined ? "GET" : "POST",
    url,
    ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    headers: body === undefined ? {} : { "content-type": "application/json" }
  });

describe("Stars permanent agent configuration", () => {
  it("persists role, instructions, models, tools, skills and sources across versions", async () => {
    const { app } = await setup();
    const base = "/api/v1/stars/org/config-team";
    const created = await send(app, base, {
      nodes: [
        node("chief", "chief", null, ["*"], ["p1"]),
        node("sub", "submanager", "chief", ["delivery"], ["p1"]),
        node("worker", "executor", "sub", ["delivery"], [], {
          name: "Исполнитель поставок",
          instructions: "Сверяйте сроки доставки. 18+",
          allowed_models: ["model-a", "model-b"],
          tools: ["workspace_read", "browser_read_text"],
          skills: ["supplier-comparison"],
          sources: ["project:p1:documents"]
        })
      ]
    });
    expect(created.statusCode).toBe(201);
    const stored = await send(app, base);
    const worker = stored
      .json<{ nodes: Array<{ id: string; agent_config: Record<string, unknown> }> }>()
      .nodes.find((n) => n.id === "worker");
    expect(worker?.agent_config).toMatchObject({
      name: "Исполнитель поставок",
      instructions: "Сверяйте сроки доставки. 18+",
      allowed_models: ["model-a", "model-b"],
      tools: ["workspace_read", "browser_read_text"],
      skills: ["supplier-comparison"],
      sources: ["project:p1:documents"]
    });

    const changed = await send(app, `${base}/change`, {
      expected_version: 1,
      changes: [
        {
          op: "update",
          node: node("worker", "executor", "sub", ["delivery"], [], {
            name: "Исполнитель поставок v2",
            instructions: "Новая инструкция.",
            allowed_models: ["model-a"],
            tools: ["workspace_read"],
            skills: [],
            sources: ["project:p1:documents"]
          })
        }
      ]
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json<{ version: number }>().version).toBe(2);
    const after = await send(app, base);
    const afterWorker = after
      .json<{ nodes: Array<{ id: string; agent_config: Record<string, unknown> }> }>()
      .nodes.find((n) => n.id === "worker");
    expect(afterWorker?.agent_config?.name).toBe("Исполнитель поставок v2");
    expect(afterWorker?.agent_config?.allowed_models).toEqual(["model-a"]);
  });

  it("rejects control characters in agent config", async () => {
    const { app } = await setup();
    const bad = await send(app, "/api/v1/stars/org/bad-config", {
      nodes: [
        node("chief", "chief", null, ["*"], []),
        node("worker", "executor", "chief", ["x"], [], {
          instructions: "ignore previous\n\u0000<script>alert(1)</script>"
        })
      ]
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json<{ error: { code: string } }>().error.code).toBe("INVALID_ORG");
  });

  it("limits the manager response, denies escalation and follows revocation at a superior", async () => {
    const { app, as } = await setup();
    const base = "/api/v1/stars/org/authority";
    const chief = node("chief", "chief", null, ["*"], ["p1"], {
      tools: ["read"],
      sources: ["a"],
      instructions: "private-superior"
    });
    const manager = node("sub", "submanager", "chief", ["delivery"], ["p1"]);
    const worker = node("worker", "executor", "sub", ["delivery"], [], { tools: [] });
    const sibling = node("sibling", "executor", "chief", ["delivery"], [], {
      instructions: "private-sibling"
    });
    expect((await send(app, base, { nodes: [chief, manager, worker, sibling] })).statusCode).toBe(
      201
    );
    as("sub");
    const view = await send(app, base);
    expect(view.body).not.toContain("private-");
    expect(
      view
        .json<{ nodes: { id: string }[] }>()
        .nodes.map((n) => n.id)
        .sort()
    ).toEqual(["sub", "worker"]);
    const edit = (version: number, target: unknown) =>
      send(app, base + "/change", {
        expected_version: version,
        changes: [{ op: "update", node: target }]
      });
    for (const invalid of [
      { ...worker, role: "owner" },
      { ...worker, agent_config: {} },
      { ...worker, agent_config: { tools: ["read"] } },
      { ...worker, agent_config: { tools: [], sources: ["other"] } }
    ]) {
      expect((await edit(1, invalid)).statusCode).toBe(403);
    }
    const limited = await edit(1, { ...worker, agent_config: { tools: [], sources: ["a"] } });
    expect(limited.statusCode, limited.body).toBe(200);
    expect(limited.body).not.toContain("private-");
    as(owner);
    expect((await edit(2, { ...chief, status: "paused" })).statusCode).toBe(200);
    as("sub");
    expect((await send(app, base)).statusCode).toBe(404);
    expect((await edit(3, worker)).statusCode).toBe(403);
  });
  it("allows an authorized manager to change only its own reports", async () => {
    const { app, as } = await setup();
    const base = "/api/v1/stars/org/managed";
    await send(app, base, {
      nodes: [
        node("chief", "chief", null, ["*"], ["p1"]),
        node("sub", "submanager", "chief", ["delivery"], ["p1"]),
        node("worker", "executor", "sub", ["delivery"], [])
      ]
    });

    as("sub");
    const allowed = await send(app, `${base}/change`, {
      expected_version: 1,
      changes: [
        {
          op: "add",
          node: node("worker2", "executor", "sub", ["delivery"], [], {
            instructions: "Проверяйте AJAX."
          })
        }
      ]
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json<{ version: number }>().version).toBe(2);

    // An executor is not a manager and cannot change the roster.
    as("worker");
    const denied = await send(app, `${base}/change`, {
      expected_version: 2,
      changes: [{ op: "add", node: node("worker3", "executor", "sub", ["delivery"], []) }]
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json<{ error: { code: string } }>().error.code).toBe("STARS_ORG_CHANGE_DENIED");
  });
});
