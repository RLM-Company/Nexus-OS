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

it.each([true, false])(
  "checks style against the saved Stars result (matching answer: %s)",
  async (matches) => {
    const app = Fastify();
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(db.sqlite),
        identityFor: identity("owner-style")
      });
      const created = await app.inject({
        method: "POST",
        url: "/api/v1/stars/missions",
        payload: {
          client_request_id: randomUUID(),
          team_scope: "team-style",
          goal: "Сверить цены двух поставщиков"
        }
      });
      expect(created.statusCode).toBe(200);
      const mission = created.json<{ id: string; version: number }>();
      const url = "/api/v1/stars/missions/" + mission.id + "/events";
      const send = async (body: Record<string, unknown>) => {
        const response = await app.inject({ method: "POST", url, payload: body });
        expect(response.statusCode, response.body).toBe(200);
        return response.json<{ version: number }>();
      };
      let state = await send({
        type: "brief",
        goal: "Сверить цены",
        expected_version: mission.version
      });
      state = await send({
        type: "plan",
        agents: [
          { id: "chief", role: "manager", task: "координировать", context_scopes: [] },
          { id: "worker", role: "executor", task: "сверить", context_scopes: [] },
          { id: "senior", role: "senior", task: "проверить", context_scopes: [] }
        ],
        expected_version: state.version
      });
      const answer = "- A: 5 дней\n- B: 7 дней";
      await send({
        type: "result",
        agent_id: "worker",
        summary: matches ? answer : "гарантировано",
        style_evaluation: {
          source: "A: 5 дней; B: 7 дней",
          answer,
          required_facts: ["5 дней", "7 дней"],
          forbidden: ["гарантировано"],
          format: "bullets"
        },
        expected_version: state.version
      });
      const read = await app.inject({
        method: "GET",
        url: "/api/v1/stars/missions/" + mission.id
      });
      expect(read.statusCode).toBe(200);
      const body = read.json<{
        results: Array<{
          agent_id: string;
          verification: string;
          style_check?: { passed: boolean };
        }>;
      }>();
      const result = body.results.find((item) => item.agent_id === "worker")!;
      expect(result.style_check?.passed).toBe(matches);
      expect(result.verification).toBe("pending");
    } finally {
      await app.close();
      db.close();
    }
  }
);
