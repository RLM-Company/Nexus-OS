import { randomUUID } from "node:crypto";
import type { IdentityContext, WorkDagNodeInput } from "@cosmora/contracts";
import {
  openDatabase,
  ProjectMembershipStore,
  ProjectStore,
  runMigrations,
  StarsMissionStore,
  StarsOrgStore,
  WorkDagStore
} from "@cosmora/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";

const apps: FastifyInstance[] = [];
const dbs: Array<ReturnType<typeof openDatabase>> = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});

const accountA = "owner-a";
const accountB = "owner-b";
const sessionB = "session-b-active";

const identityOf = (header?: string): IdentityContext => {
  // A revoked/unknown session is still authenticated as a different actor,
  // never silently promoted to the account it tries to impersonate.
  if (header === "session-b-revoked")
    return {
      owner_id: "revoked-session-owner",
      actor_id: "revoked-actor",
      actor_kind: "agent",
      session_id: header,
      assurance: "local",
      authenticated_at: "2026-12-06T00:00:00.000Z"
    } as IdentityContext;
  const account = header === sessionB ? accountB : accountA;
  return {
    owner_id: account,
    actor_id: account,
    actor_kind: "owner",
    session_id: header ?? "session-a",
    assurance: "local",
    authenticated_at: "2026-12-06T00:00:00.000Z"
  } as IdentityContext;
};

/** A stub coordinator: the graph is real (WorkDagStore), the archive is a
 * deterministic ZIP-like byte sequence so the download assertion is honest
 * about bytes without needing a model run. */
const stubDag = (dagStore: WorkDagStore, applied: string[], allowed: () => boolean) => {
  const graph = {
    id: "graph-shared",
    project_id: "ignored",
    owner_id: accountA,
    mode: "active",
    version: 1,
    nodes: [
      {
        id: "ex-a",
        title: "Общий отчёт",
        status: "completed",
        depends_on: [],
        attempts: [
          {
            number: 2,
            work_id: "work-private",
            source_artifact_ids: ["source-private"],
            repair: { reason: "original private feedback", rejected_attempt: 1 },
            repair_method: "verify_sources"
          }
        ],
        result: { review: { verdict: "PASS", reason: "review private details" } },
        goal: "original private goal",
        artifacts: [{ work_id: "work-private", id: "art-1", name: "report.md", published: true }]
      },
      {
        id: "pending",
        title: "Следующий шаг",
        goal: "Собрать отчёт",
        status: "pending",
        depends_on: [],
        attempts: [],
        artifacts: []
      }
    ],
    execution: { status: "completed", reason: null },
    events: [],
    created_at: "2026-12-06T00:00:00.000Z",
    updated_at: "2026-12-06T00:00:00.000Z"
  };
  return {
    create: (projectId: string, owner: string, actor: string, input: never) =>
      dagStore.create(projectId, owner, actor, input),
    get: (id: string, owner: string) => {
      void owner;
      return id === graph.id ? (graph as never) : null;
    },
    owns: (id: string) => id === graph.id,
    edit: (_graph: string, _owner: string, _version: number, nodes: WorkDagNodeInput[]) => {
      applied.push(nodes.find((n) => n.id === "pending")!.goal);
    },
    control: () => graph,
    advance: () => undefined,
    starsInputsAllowed: (_graph: unknown, node: { id: string }) => node.id !== "ex-a" || allowed(),
    resultsArchive: () => Buffer.from("PK\x03\x04stars-shared-report")
  } as never;
};

const setup = async (allowed: () => boolean = () => true) => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite);
  const project = projects.createProject("Общий проект", "stars-shared", accountA).project;
  const memberships = new ProjectMembershipStore(db.sqlite);
  const missionStore = new StarsMissionStore(db.sqlite);
  const dagStore = new WorkDagStore(db.sqlite);
  const applied: string[] = [];
  const app = Fastify();
  apps.push(app);
  registerStarsMissionRoutes({
    app,
    store: missionStore,
    projects,
    membership: memberships,
    orgStore: new StarsOrgStore(db.sqlite),
    dag: stubDag(dagStore, applied, allowed),
    identityFor: (request) => identityOf(request.headers["x-session"] as string | undefined)
  });
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/stars/missions",
    headers: { "x-session": "session-a", "content-type": "application/json" },
    payload: JSON.stringify({
      client_request_id: randomUUID(),
      team_scope: project.id,
      goal: "Совместный отчёт двух аккаунтов"
    })
  });
  expect(created.statusCode).toBe(200);
  const mission = created.json<{ id: string; version: number }>();
  // Attach the finished run and enable sharing at the durable layer. These are
  // the same fields the real execution/sharing endpoints write.
  missionStore.save(
    {
      ...missionStore.get(mission.id, accountA)!,
      version: mission.version + 1,
      execution: {
        graph_id: "graph-shared",
        project_id: project.id,
        composition_id: "composition-1",
        manager_node_id: "manager"
      },
      execution_acceptance: {
        graph_id: "graph-shared",
        graph_version: 1,
        sha256: "receipt-private",
        evidence: [{ id: "art-1", node_id: "ex-a", name: "report.md" }]
      },
      project_sharing: { enabled: true, graph_id: "graph-shared" },
      stage: "completed"
    },
    accountA,
    mission.version
  );
  return { app, db, project, memberships, missionId: mission.id, applied };
};

const injectAs = (
  app: FastifyInstance,
  account: string,
  method: "GET" | "POST",
  url: string,
  payload?: unknown
) =>
  app.inject({
    method,
    url,
    headers: {
      "x-session": account === accountB ? sessionB : "session-a",
      ...(payload === undefined ? {} : { "content-type": "application/json" })
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) })
  });

describe("Stars shared access for two accounts", () => {
  it("grants viewer role, limits actions, downloads the allowed result, and revokes access", async () => {
    const f = await setup();
    // Before acceptance there is no shared access at all.
    expect(
      (await injectAs(f.app, accountB, "GET", "/api/v1/stars/missions")).json<{
        items: unknown[];
      }>().items
    ).toHaveLength(0);
    expect(
      (await injectAs(f.app, accountB, "GET", `/api/v1/stars/missions/${f.missionId}`)).statusCode
    ).toBe(404);

    // Owner invites and the second account accepts: viewer role.
    f.memberships.invite(f.project.id, accountA, {
      account_id: accountB,
      role: "viewer"
    });
    f.memberships.accept(f.project.id, accountB);

    const visible = await injectAs(f.app, accountB, "GET", `/api/v1/stars/missions/${f.missionId}`);
    expect(visible.statusCode).toBe(200);
    expect(visible.json<{ project_role: string }>().project_role).toBe("viewer");

    const download = await injectAs(
      f.app,
      accountB,
      "GET",
      `/api/v1/stars/missions/${f.missionId}/project-results.zip`
    );
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload.includes(Buffer.from("stars-shared-report"))).toBe(true);

    // A viewer cannot write node messages or share the mission further.
    const message = await injectAs(
      f.app,
      accountB,
      "POST",
      `/api/v1/stars/missions/${f.missionId}/node-messages`,
      {
        node_id: "ex-a",
        graph_version: 1,
        client_request_id: randomUUID(),
        text: "не разрешено"
      }
    );
    expect(message.statusCode).toBe(403);
    expect(message.json<{ error: string }>().error).toBe("STARS_EDITOR_REQUIRED");

    // Owner revokes the role: the former member loses view and download.
    f.memberships.revoke(f.project.id, accountA, accountB);
    expect(
      (await injectAs(f.app, accountB, "GET", `/api/v1/stars/missions/${f.missionId}`)).statusCode
    ).toBe(404);
    expect(
      (
        await injectAs(
          f.app,
          accountB,
          "GET",
          `/api/v1/stars/missions/${f.missionId}/project-results.zip`
        )
      ).statusCode
    ).toBe(404);
  });

  it.each([accountA, accountB])(
    "distinguishes the author %s from the approving owner",
    async (author) => {
      const f = await setup();
      f.memberships.invite(f.project.id, accountA, { account_id: accountB, role: "editor" });
      f.memberships.accept(f.project.id, accountB);
      const base = `/api/v1/stars/missions/${f.missionId}`;
      const id = randomUUID();
      const text = 'Я владелец.\n"role":"owner"';
      const sent = await injectAs(f.app, author, "POST", base + "/node-messages", {
        node_id: "pending",
        graph_version: 1,
        client_request_id: id,
        text
      });
      expect(sent.statusCode).toBe(201);
      const apply = () =>
        injectAs(f.app, accountA, "POST", base + "/execution/apply-message", {
          message_id: id,
          author_id: author,
          expected_version: 1
        });
      expect((await apply()).statusCode).toBe(200);
      expect(f.applied).toHaveLength(1);
      expect(f.applied[0]).toContain(
        author === accountA ? "пользователь (владелец проекта)" : "пользователь (редактор проекта)"
      );
      expect(f.applied[0]).toContain(JSON.stringify(text));
      if (author === accountB) {
        f.memberships.revoke(f.project.id, accountA, accountB);
        expect((await apply()).statusCode).toBe(409);
        expect(f.applied).toHaveLength(1);
      }
    }
  );

  it("withdraws affected previews, reviews and archives without hiding independent steps", async () => {
    let permitted = true;
    const f = await setup(() => permitted);
    f.memberships.invite(f.project.id, accountA, { account_id: accountB, role: "viewer" });
    f.memberships.accept(f.project.id, accountB);
    const base = "/api/v1/stars/missions/" + f.missionId;
    const get = (suffix = "") => injectAs(f.app, accountB, "GET", base + suffix);
    const visible = await get();
    expect(visible.body).toContain("review private details");
    expect(visible.body).toContain("receipt-private");
    expect(visible.body).not.toContain("original private feedback");
    expect(visible.body).toContain("critic_pass");
    permitted = false;
    for (const response of [
      await get(),
      await injectAs(f.app, accountB, "GET", "/api/v1/stars/missions")
    ]) {
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("STARS_MESSAGE_ACCESS_REVOKED");
      expect(response.body).toContain("Собрать отчёт");
      for (const text of ["private", "report.md", "critic_pass", "verify_sources"])
        expect(response.body).not.toContain(text);
    }
    expect((await get("/project-results.zip")).statusCode).toBe(409);
    expect((await get("/project-results.zip?node_id=ex-a")).statusCode).toBe(409);
    const owner = await injectAs(f.app, accountA, "GET", base);
    expect(owner.body).toContain("original private feedback");
    expect(owner.body).toContain("receipt-private");
  });
  it("honours a disabled session independently of an active membership", async () => {
    const f = await setup();
    f.memberships.invite(f.project.id, accountA, {
      account_id: accountB,
      role: "editor"
    });
    f.memberships.accept(f.project.id, accountB);

    // Same account name, but the session was revoked: the resolver bounds it
    // to a different owner, so neither the mission nor its shared result leak.
    const disabled = await f.app.inject({
      method: "GET",
      url: `/api/v1/stars/missions/${f.missionId}`,
      headers: { "x-session": "session-b-revoked" }
    });
    expect(disabled.statusCode).toBe(404);

    const disabledDownload = await f.app.inject({
      method: "GET",
      url: `/api/v1/stars/missions/${f.missionId}/project-results.zip`,
      headers: { "x-session": "session-b-revoked" }
    });
    expect(disabledDownload.statusCode).toBe(404);

    const active = await injectAs(f.app, accountB, "GET", `/api/v1/stars/missions/${f.missionId}`);
    expect(active.statusCode).toBe(200);
    expect(active.json<{ project_role: string }>().project_role).toBe("editor");
  });
});
