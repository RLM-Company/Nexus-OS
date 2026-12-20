import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { openDatabase, runMigrations, StarsMissionStore } from "@cosmora/db";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";

const identity = (owner: string) => () => ({
  owner_id: owner,
  actor_id: owner,
  actor_kind: "owner" as const,
  session_id: owner,
  assurance: "local" as const,
  authenticated_at: new Date().toISOString(),
  expires_at: new Date().toISOString()
});

it("recovers a lost Stars mission response without creating a second mission", async () => {
  const app = Fastify();
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    registerStarsMissionRoutes({
      app,
      store: new StarsMissionStore(db.sqlite),
      identityFor: identity("owner-reconnect")
    });
    const clientRequestId = randomUUID();
    const payload = {
      client_request_id: clientRequestId,
      team_scope: "team-reconnect",
      goal: "Продолжить после потери соединения"
    };
    const first = await app.inject({
      method: "POST",
      url: "/api/v1/stars/missions",
      payload
    });
    expect(first.statusCode).toBe(200);
    const created = first.json<{ id: string; version: number }>();
    // The response was lost; the client retries the identical request.
    const replay = await app.inject({
      method: "POST",
      url: "/api/v1/stars/missions",
      payload
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json<{ id: string; version: number }>()).toEqual(created);

    const list = await app.inject({
      method: "GET",
      url: "/api/v1/stars/missions?team_scope=team-reconnect"
    });
    expect(list.statusCode).toBe(200);
    const items = list.json<{ items: { id: string }[] }>().items;
    expect(items.filter((item) => item.id === created.id)).toHaveLength(1);

    // A stale event cannot silently overwrite the continued state.
    const url = "/api/v1/stars/missions/" + created.id + "/events";
    const brief = await app.inject({
      method: "POST",
      url,
      payload: {
        type: "brief",
        goal: payload.goal,
        expected_version: created.version
      }
    });
    expect(brief.statusCode).toBe(200);
    const stale = await app.inject({
      method: "POST",
      url,
      payload: { type: "brief", goal: payload.goal + " stale", expected_version: created.version }
    });
    expect(stale.statusCode).not.toBe(200);
  } finally {
    await app.close();
    db.close();
  }
});
