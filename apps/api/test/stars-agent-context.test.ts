import type { IdentityContext } from "@cosmora/contracts";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerStarsAgentContextRoutes } from "../src/stars-agent-context-routes.js";
import type { AgentKnowledge } from "@cosmora/core";

const identity: IdentityContext = {
  owner_id: "owner",
  actor_id: "owner",
  actor_kind: "owner",
  assurance: "local",
  session_id: "test",
  authenticated_at: "2026-12-08T10:00:00.000Z"
} as IdentityContext;
const knowledge: AgentKnowledge[] = [
  {
    id: "constraint",
    kind: "constraint",
    text: "Never invent a source",
    title: "constraint",
    scope: "team",
    origin: { owner_id: "owner", business_id: "biz-1" },
    version: 1,
    updated_at: "2026-12-08T10:00:00.000Z",
    priority: true
  },
  {
    id: "project-1-fact",
    kind: "fact",
    text: "Project 1 note",
    title: "fact",
    scope: "project",
    origin: { owner_id: "owner", business_id: "biz-1", project_id: "project-1" },
    version: 1,
    updated_at: "2026-12-08T10:00:00.000Z"
  },
  {
    id: "project-2-fact",
    kind: "fact",
    text: "Project 2 note",
    title: "fact",
    scope: "project",
    origin: { owner_id: "owner", business_id: "biz-1", project_id: "project-2" },
    version: 1,
    updated_at: "2026-12-08T10:00:00.000Z"
  }
];

describe("Stars agent context route", () => {
  it("binds actor and requested agent, then intersects every source list and current revocations", async () => {
    const app = Fastify();
    let actor = identity;
    const revoked: string[] = [];
    let reads = 0;
    registerStarsAgentContextRoutes({
      app,
      identityFor: () => actor,
      resolveMission: () => ({
        agent_id: "worker",
        business_id: "biz-1",
        project_id: "project-1",
        sourceLists: [
          ["one", "two"],
          ["one", "three"]
        ]
      }),
      revokedSources: (_, project) => (project === "project-1" ? revoked : []),
      knowledge: () => {
        reads++;
        return [
          ...knowledge,
          ...["one", "two", "three"].map((id) => ({
            ...knowledge[1]!,
            id,
            text: "source-" + id,
            origin: { ...knowledge[1]!.origin, source_id: id }
          }))
        ];
      }
    });
    try {
      const url = "/api/v1/stars/missions/m1/agent-context?step=review&agent_id=";
      for (const other of [
        { ...identity, actor_kind: "agent" as const },
        { ...identity, actor_id: "not-owner" }
      ]) {
        actor = other;
        expect((await app.inject(url + "worker")).statusCode).toBe(403);
      }
      actor = identity;
      expect((await app.inject(url + "stranger")).statusCode).toBe(404);
      expect(reads).toBe(0);
      const response = await app.inject(url + "worker");
      expect(response.json<{ items: { id: string }[] }>().items.map((i) => i.id)).toEqual(["one"]);
      revoked.push("one");
      const after = await app.inject(url + "worker");
      expect(after.json()).toMatchObject({ items: [], revoked_refused: 1 });
      expect(after.body).not.toContain("source-one");
    } finally {
      await app.close();
    }
  });
  it("serves only the mission's own project and refuses unknown missions", async () => {
    const app = Fastify();
    registerStarsAgentContextRoutes({
      app,
      identityFor: () => identity,
      resolveMission: (ownerId, id) =>
        id === "mission-1" && ownerId === "owner"
          ? { agent_id: "agent-a", business_id: "biz-1", project_id: "project-1" }
          : null,
      knowledge: (_ownerId, businessId, projectId) =>
        knowledge.filter(
          (item) =>
            item.origin.business_id === businessId &&
            (item.scope !== "project" || item.origin.project_id === projectId)
        )
    });
    try {
      const ok = await app.inject({
        method: "GET",
        url: "/api/v1/stars/missions/mission-1/agent-context?step=step-3"
      });
      expect(ok.statusCode).toBe(200);
      const ids = ok.json<{ items: Array<{ id: string }> }>().items.map((i) => i.id);
      expect(ids).toContain("project-1-fact");
      expect(ids).not.toContain("project-2-fact");
      const missing = await app.inject({
        method: "GET",
        url: "/api/v1/stars/missions/mission-2/agent-context?step=step-3"
      });
      expect(missing.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
