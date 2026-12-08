import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { registerDeveloperStarsRoutes } from "../src/developer-api/stars-routes.js";
import {
  DeveloperApiStore,
  openDatabase,
  ProjectStore,
  runMigrations,
  StarsMissionStore
} from "@cosmora/db";
import type { IdentityContext } from "@cosmora/contracts";
import { afterEach, describe, expect, it } from "vitest";

const apps: FastifyInstance[] = [];
const dbs: Array<ReturnType<typeof openDatabase>> = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});

async function setup() {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const keys = new DeveloperApiStore(db.sqlite);
  const projects = new ProjectStore(db.sqlite);
  const missions = new StarsMissionStore(db.sqlite);
  const ownerA = "key-owner-a";
  const ownerB = "key-owner-b";
  const projectA = projects.createProject("A", "stars-api-a", ownerA).project;
  const projectB = projects.createProject("B", "stars-api-b", ownerB).project;
  const issuedA = keys.issue(ownerA, ["stars.read", "stars.write"], 3600, new Date());
  const issuedB = keys.issue(ownerB, ["stars.read"], 3600, new Date());
  const identityFor = (request: FastifyRequest): IdentityContext => {
    const header = request.headers.authorization;
    if (typeof header !== "string") throw new Error("UNAUTHENTICATED");
    const key = keys.resolve(header.slice("Bearer ".length), new Date());
    return {
      owner_id: key.owner_id,
      actor_id: key.key_id,
      actor_kind: "owner",
      session_id: "developer:" + key.key_id,
      assurance: "local",
      authenticated_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60000).toISOString()
    };
  };
  const app = Fastify();
  apps.push(app);
  registerDeveloperStarsRoutes({ app, store: keys, missions, projects, identityFor });
  return { app, db, keys, missions, ownerA, ownerB, projectA, projectB, issuedA, issuedB };
}

const call = (
  app: FastifyInstance,
  token: string,
  method: "GET" | "POST",
  url: string,
  payload?: unknown
) =>
  app.inject({
    method,
    url,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { "content-type": "application/json" })
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) })
  });

describe("external Stars API scopes and isolation", () => {
  it(
    "reads and writes only the key owner's project, never a foreign one",
    { timeout: 30000 },
    async () => {
      const f = await setup();
      const create = await call(
        f.app,
        f.issuedA.token,
        "POST",
        "/api/v1/developer/v1/stars/missions",
        { client_request_id: randomUUID(), project_id: f.projectA.id, goal: "ВнешняяStars-задача" }
      );
      expect(create.statusCode).toBe(201);
      const mission = create.json<{ id: string }>();
      expect(
        (
          await call(
            f.app,
            f.issuedA.token,
            "GET",
            `/api/v1/developer/v1/stars/missions/${mission.id}`
          )
        ).statusCode
      ).toBe(200);
      expect(
        (
          await call(f.app, f.issuedB.token, "POST", "/api/v1/developer/v1/stars/missions", {
            client_request_id: randomUUID(),
            project_id: f.projectB.id,
            goal: "Нет прав"
          })
        ).statusCode
      ).toBe(403);
      expect(
        (
          await call(
            f.app,
            f.issuedB.token,
            "GET",
            `/api/v1/developer/v1/stars/missions/${mission.id}`
          )
        ).statusCode
      ).toBe(404);
      expect(
        (
          await call(f.app, f.issuedA.token, "POST", "/api/v1/developer/v1/stars/missions", {
            client_request_id: randomUUID(),
            project_id: f.projectB.id,
            goal: "Чужой проект"
          })
        ).statusCode
      ).toBe(403);
    }
  );

  it(
    "blocks human-authority events and stops working after key revocation",
    { timeout: 30000 },
    async () => {
      const f = await setup();
      const created = await call(
        f.app,
        f.issuedA.token,
        "POST",
        "/api/v1/developer/v1/stars/missions",
        { client_request_id: randomUUID(), project_id: f.projectA.id, goal: "Результат команды" }
      );
      const id = created.json<{ id: string }>().id;
      const version = created.json<{ version: number }>().version;
      expect(
        (
          await call(
            f.app,
            f.issuedA.token,
            "POST",
            `/api/v1/developer/v1/stars/missions/${id}/events`,
            {
              type: "brief",
              expected_version: version,
              goal: "Уточнение задачи"
            }
          )
        ).statusCode
      ).toBe(202);
      expect(
        (
          await call(
            f.app,
            f.issuedA.token,
            "POST",
            `/api/v1/developer/v1/stars/missions/${id}/events`,
            {
              type: "accept",
              expected_version: version + 1
            }
          )
        ).statusCode
      ).toBe(400);
      f.keys.revoke(f.ownerA, f.issuedA.key_id, new Date());
      // Revoked key no longer resolves: access is denied, not downgraded.
      expect(
        (await call(f.app, f.issuedA.token, "GET", `/api/v1/developer/v1/stars/missions/${id}`))
          .statusCode
      ).toBeGreaterThanOrEqual(400);
    }
  );
});
