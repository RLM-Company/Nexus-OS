import { randomUUID } from "node:crypto";
import type { IdentityContext } from "@cosmora/contracts";
import {
  openDatabase,
  ProjectMembershipStore,
  ProjectStore,
  runMigrations,
  StarsCollaborationStore,
  StarsMissionStore,
  StarsOrgStore,
  WorkDagStore
} from "@cosmora/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { registerProjectMembershipRoutes } from "../src/project-membership-routes.js";

const apps: FastifyInstance[] = [];
const dbs: Array<ReturnType<typeof openDatabase>> = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});

const ownerA = "owner-a";
const ownerB = "owner-b";
const ownerC = "owner-c";

const identityOf = (header?: string): IdentityContext => {
  const account = header ?? ownerA;
  return {
    owner_id: account,
    actor_id: account,
    actor_kind: "owner",
    session_id: header ?? "session-a",
    assurance: "local",
    authenticated_at: "2026-12-06T00:00:00.000Z"
  } as IdentityContext;
};

async function setup() {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite);
  const project = projects.createProject("Совместный проект", "stars-collab-07", ownerA).project;
  const memberships = new ProjectMembershipStore(db.sqlite);
  const collaboration = new StarsCollaborationStore(db.sqlite);
  const missionStore = new StarsMissionStore(db.sqlite);
  const dagStore = new WorkDagStore(db.sqlite);
  const app = Fastify();
  apps.push(app);
  registerProjectMembershipRoutes(
    app,
    memberships,
    (req) => identityOf(req.headers["x-session"] as string | undefined),
    collaboration
  );
  registerStarsMissionRoutes({
    app,
    store: missionStore,
    projects,
    membership: memberships,
    orgStore: new StarsOrgStore(db.sqlite),
    collaboration,
    dag: {
      create: (p: string, o: string, a: string, input: never) => dagStore.create(p, o, a, input),
      get: () => null,
      owns: () => false,
      control: () => ({ id: "g", version: 1, nodes: [] }),
      advance: () => undefined,
      starsInputsAllowed: () => true,
      resultsArchive: () => Buffer.from("PK\x03\x04fixture")
    } as never,
    identityFor: (req) => identityOf(req.headers["x-session"] as string | undefined)
  });
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/stars/missions",
    headers: { "x-session": ownerA, "content-type": "application/json" },
    payload: JSON.stringify({
      client_request_id: randomUUID(),
      team_scope: project.id,
      goal: "Общая задача двух участников"
    })
  });
  expect(created.statusCode).toBe(200);
  const mission = created.json<{ id: string; version: number }>();
  return { app, db, project, memberships, collaboration, missionStore, missionId: mission.id };
}

const as = (
  app: FastifyInstance,
  account: string,
  method: "GET" | "POST" | "DELETE",
  url: string,
  payload?: unknown
) =>
  app.inject({
    method,
    url,
    headers: {
      "x-session": account,
      ...(payload === undefined ? {} : { "content-type": "application/json" })
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) })
  });

describe("Stars collaboration loop 07", () => {
  it(
    "changes viewer→editor with CAS, invalidates old grants and records an audit trail",
    { timeout: 30000 },
    async () => {
      const f = await setup();
      expect(
        (
          await as(f.app, ownerA, "POST", `/api/v1/projects/${f.project.id}/members/invite`, {
            account_id: ownerB,
            role: "viewer"
          })
        ).statusCode
      ).toBe(200);
      expect(
        (await as(f.app, ownerB, "POST", `/api/v1/projects/${f.project.id}/members/accept`, {}))
          .statusCode
      ).toBe(200);
      const before = f.memberships
        .members(f.project.id, ownerA)
        .members.find((m) => m.account_id === ownerB)!;
      expect(before.role).toBe("viewer");
      // Non-owner cannot change roles even knowing the exact token.
      expect(
        (
          await as(
            f.app,
            ownerB,
            "POST",
            `/api/v1/projects/${f.project.id}/members/${ownerB}/role`,
            {
              expected_token: before.accepted_at,
              role: "editor",
              reason: "self promote"
            }
          )
        ).statusCode
      ).toBe(404);
      const changed = await as(
        f.app,
        ownerA,
        "POST",
        `/api/v1/projects/${f.project.id}/members/${ownerB}/role`,
        { expected_token: before.accepted_at, role: "editor", reason: "trusted manager" }
      );
      expect(changed.statusCode).toBe(200);
      const after = changed.json<{ role: string; status: string; accepted_at: string | null }>();
      expect(after).toMatchObject({ role: "editor", status: "invited", accepted_at: null });
      // Old token no longer works and the new role is not active until re-accepted.
      expect(
        (
          await as(
            f.app,
            ownerA,
            "POST",
            `/api/v1/projects/${f.project.id}/members/${ownerB}/role`,
            {
              expected_token: before.accepted_at,
              role: "viewer",
              reason: "stale"
            }
          )
        ).statusCode
      ).toBe(409);
      expect(f.memberships.access(f.project.id, ownerB, "editor")).toBeNull();
      expect(
        await as(f.app, ownerB, "POST", `/api/v1/projects/${f.project.id}/members/accept`, {})
      ).toBeDefined();
      expect(f.memberships.access(f.project.id, ownerB, "editor")).not.toBeNull();
      const audit = f.collaboration.roleChanges(f.project.id, ownerA, ownerB);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        from_role: "viewer",
        to_role: "editor",
        changed_by: ownerA,
        reason: "trusted manager"
      });
      // Downgrade immediately removes editor powers.
      const current = f.memberships
        .members(f.project.id, ownerA)
        .members.find((m) => m.account_id === ownerB)!;
      expect(
        (
          await as(
            f.app,
            ownerA,
            "POST",
            `/api/v1/projects/${f.project.id}/members/${ownerB}/role`,
            {
              expected_token: current.accepted_at,
              role: "viewer",
              reason: "demote"
            }
          )
        ).statusCode
      ).toBe(200);
      expect(f.memberships.access(f.project.id, ownerB, "editor")).toBeNull();
    }
  );

  it(
    "records an arbitration whose resolver is the authenticated responsible actor only",
    { timeout: 30000 },
    async () => {
      const f = await setup();
      // The responsible actor must be an accepted project member to see the mission.
      await as(f.app, ownerA, "POST", `/api/v1/projects/${f.project.id}/members/invite`, {
        account_id: ownerB,
        role: "editor"
      });
      await as(f.app, ownerB, "POST", `/api/v1/projects/${f.project.id}/members/accept`, {});
      const mission = f.missionStore.get(f.missionId, ownerA)!;
      // Attach the responsible actor from the mission brief via a real event.
      const withBrief = await as(
        f.app,
        ownerA,
        "POST",
        `/api/v1/stars/missions/${f.missionId}/events`,
        {
          type: "brief",
          goal: "Совместная задача",
          author: ownerA,
          responsible: ownerB,
          criteria: ["согласованный результат"],
          input_versions: [],
          expected_version: mission.version
        }
      );
      expect(withBrief.statusCode).toBe(200);
      // Record a real conflict in mission state first.
      const missionAfterBrief = f.missionStore.get(f.missionId, ownerA)!;
      const withConflict = await as(
        f.app,
        ownerA,
        "POST",
        `/api/v1/stars/missions/${f.missionId}/events`,
        {
          type: "conflict",
          from: ownerB,
          text: "Иная формулировка цели",
          expected_version: missionAfterBrief.version
        }
      );
      expect(withConflict.statusCode).toBe(200);
      const decision = {
        client_request_id: randomUUID(),
        conflict_index: 0,
        chosen_from: ownerB,
        decision: "Принять формулировку ответственного"
      };
      // Third account cannot even see the mission (session-scoped isolation).
      const denied = await as(
        f.app,
        ownerC,
        "POST",
        `/api/v1/stars/missions/${f.missionId}/conflicts/resolve`,
        decision
      );
      expect(denied.statusCode).toBe(404);
      const receipt = await as(
        f.app,
        ownerB,
        "POST",
        `/api/v1/stars/missions/${f.missionId}/conflicts/resolve`,
        decision
      );
      expect(receipt.statusCode).toBe(200);
      expect(receipt.json<{ resolved_by: string }>().resolved_by).toBe(ownerB);
      // Replay of the same request is idempotent, not a second decision.
      const replay = await as(
        f.app,
        ownerB,
        "POST",
        `/api/v1/stars/missions/${f.missionId}/conflicts/resolve`,
        decision
      );
      expect(replay.json()).toEqual(receipt.json());
      expect(f.collaboration.decisions(ownerA, f.missionId)).toHaveLength(1);
      expect(f.collaboration.decisions(ownerA, f.missionId)[0]!.chosen_from).toBe(ownerB);
      // The named responsible editor can lose write authority between attempts.
      f.memberships.revoke(f.project.id, ownerA, ownerB);
      f.memberships.invite(f.project.id, ownerA, { account_id: ownerB, role: "viewer" });
      f.memberships.accept(f.project.id, ownerB);
      expect(f.memberships.canAccess(f.project.id, ownerB)).toBe(true);
      const downgraded = await as(
        f.app,
        ownerB,
        "POST",
        "/api/v1/stars/missions/" + f.missionId + "/conflicts/resolve",
        decision
      );
      expect(downgraded.statusCode).toBe(404);
      expect(f.collaboration.decisions(ownerA, f.missionId)).toHaveLength(1);
    }
  );

  it("stops accepted editor actions immediately after revocation during work", async () => {
    const f = await setup();
    await as(f.app, ownerA, "POST", `/api/v1/projects/${f.project.id}/members/invite`, {
      account_id: ownerB,
      role: "editor"
    });
    await as(f.app, ownerB, "POST", `/api/v1/projects/${f.project.id}/members/accept`, {});
    expect(f.memberships.access(f.project.id, ownerB, "editor")).not.toBeNull();
    // Revoke while the mission is published/shared: store-level editor writes
    // and DAG message admission both require a still-active accepted member.
    f.memberships.revoke(f.project.id, ownerA, ownerB);
    expect(f.memberships.access(f.project.id, ownerB, "editor")).toBeNull();
    expect(f.memberships.canAccess(f.project.id, ownerB)).toBe(false);
    expect(f.collaboration.roleChanges(f.project.id, ownerA, ownerB)).toEqual([]);
    const missionAfter = f.missionStore.get(f.missionId, ownerB);
    expect(missionAfter).toBeNull();
  });
});
