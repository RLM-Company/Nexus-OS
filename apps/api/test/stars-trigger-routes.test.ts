import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadServerConfig } from "@cosmora/config";
import { openDatabase, runMigrations, StarsMissionStore } from "@cosmora/db";
import { createStarsMission } from "@cosmora/core";
import { buildApp } from "../src/app.js";
import { LOCAL_DEVELOPMENT_IDENTITY, StaticIdentityResolver } from "../src/identity.js";

const owner = LOCAL_DEVELOPMENT_IDENTITY.owner_id;
const at = "2026-12-08T10:00:00.000Z";
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof buildApp>;
let missions: StarsMissionStore;
let foreign: ReturnType<typeof buildApp>;

beforeEach(async () => {
  db = openDatabase(":memory:");
  await runMigrations(db);
  db.sqlite
    .prepare(
      "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES ('project-a',?,'P','ACTIVE','now','now')"
    )
    .run(owner);
  missions = new StarsMissionStore(db.sqlite);
  const mission = createStarsMission({ id: "m-route", team_scope: "project-a" });
  missions.save(
    {
      ...mission,
      stage: "working",
      agents: [
        {
          id: "manager",
          role: "manager",
          task: "Coordinate",
          context_scopes: ["project-a"],
          status: "assigned",
          replaced_by: null,
          handoff: null
        }
      ]
    } as never,
    owner,
    0
  );
  const config = loadServerConfig({ NODE_ENV: "test" });
  app = buildApp({ config, database: db, starsMissionStore: missions });
  foreign = buildApp({
    config,
    database: db,
    starsMissionStore: missions,
    identityResolver: new StaticIdentityResolver({
      ...LOCAL_DEVELOPMENT_IDENTITY,
      owner_id: "other-owner"
    })
  });
});
afterEach(async () => {
  await app.close();
  await foreign.close();
  db.close();
});

const call = async (target: ReturnType<typeof buildApp>, body: unknown) =>
  target.inject({
    method: "POST",
    url: "/api/v1/stars/triggers/evaluate",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify(body)
  });

describe("Stars trigger management route", () => {
  it("wakes once and keeps the same mission for a repeated event", async () => {
    const body = { source_id: "event-route", kind: "event", project_id: null, at };
    const first = await call(app, body);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ wake: true, applied: true, mission_id: "m-route" });
    const repeated = await call(app, body);
    expect(repeated.json()).toMatchObject({ applied: false, reason: "already_dispatched" });
    const saved = missions.get("m-route", owner) as unknown as {
      messages: Array<{ text: string }>;
      version: number;
    };
    expect(saved.messages).toHaveLength(1);
    expect(saved.version).toBe(2);
    const history = await app.inject({
      method: "GET",
      url: "/api/v1/stars/triggers/history?missionId=m-route"
    });
    expect(history.statusCode).toBe(200);
    const items = history.json<{ items: Array<{ mission_id: string; source_id: string }> }>().items;
    expect(items).toHaveLength(1);
    expect(items[0]!.mission_id).toBe("m-route");
    expect(items[0]!.source_id).toContain("event-route");
  });

  it("does not trust a foreign owner and refuses malformed triggers", async () => {
    const denied = await call(foreign, {
      source_id: "event-foreign",
      kind: "event",
      project_id: null,
      at
    });
    expect(denied.json()).toMatchObject({ wake: false, applied: false });
    const invalid = await call(app, { source_id: "", kind: "shell", project_id: null, at });
    expect(invalid.statusCode).toBe(400);
  });
});
