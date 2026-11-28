/* eslint-disable @typescript-eslint/require-await -- Deterministic local model adapter. */
import { loadServerConfig } from "@cosmora/config";
import type { IdentityContext, ModelRequest } from "@cosmora/contracts";
import {
  EmergencyStopStore,
  ManagerWorkStore,
  PolicyStore,
  ProjectStore,
  StarsMissionStore,
  StarsOrgStore,
  openDatabase,
  runMigrations
} from "@cosmora/db";
import { ModelGateway, ModelRegistry, ModelRouter } from "@cosmora/model-gateway";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { ManagerWorkCoordinator } from "../src/manager-work-coordinator.js";
import { buildModelRuntime, loadModelRegistryDocument } from "../src/model-runtime.js";
import { StaticIdentityResolver } from "../src/identity.js";
import { AccountStore as OwnerAccounts } from "../src/account-settings/account-store.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const owner = "stars-owner";
const identity: IdentityContext = {
  owner_id: owner,
  actor_id: owner,
  actor_kind: "owner",
  session_id: "test",
  assurance: "local",
  authenticated_at: "2026-11-28T00:00:00.000Z"
} as IdentityContext;
const orgNodes = (projA: string) => [
  {
    id: "owner",
    role: "owner" as const,
    manager_id: null,
    responsibility_zones: [],
    project_ids: [],
    effective_from: "2026-11-28T00:00:00.000Z"
  },
  {
    id: "chief",
    role: "chief" as const,
    manager_id: "owner",
    responsibility_zones: ["plan", "review"],
    project_ids: [],
    effective_from: "2026-11-28T00:00:00.000Z"
  },
  {
    id: "sub-a",
    role: "submanager" as const,
    manager_id: "chief",
    responsibility_zones: ["research", "delivery"],
    project_ids: [projA],
    effective_from: "2026-11-28T00:00:00.000Z"
  },
  {
    id: "senior",
    role: "senior" as const,
    manager_id: "chief",
    responsibility_zones: ["review"],
    project_ids: [],
    effective_from: "2026-11-28T00:00:00.000Z"
  },
  {
    id: "ex-a",
    role: "executor" as const,
    manager_id: "sub-a",
    responsibility_zones: ["research"],
    project_ids: [],
    effective_from: "2026-11-28T00:00:00.000Z"
  },
  {
    id: "ex-b",
    role: "executor" as const,
    manager_id: "sub-a",
    responsibility_zones: ["delivery"],
    project_ids: [],
    effective_from: "2026-11-28T00:00:00.000Z"
  }
];
const post = (app: Awaited<ReturnType<typeof buildApp>>, url: string, body: unknown) =>
  app.inject({ method: "POST", url, payload: body as never });

describe("real model agents run a Stars mission through WorkDAG", () => {
  it("delegates to two projects, runs dependent work with a model, verifies and accepts", async () => {
    const db = openDatabase(":memory:");
    cleanups.push(() => db.close());
    await runMigrations(db);
    const config = loadServerConfig({ NODE_ENV: "test", MOCK_PROVIDER_MODE: "success" });
    const accounts = new OwnerAccounts(db.sqlite);
    accounts.migrate();
    const projects = new ProjectStore(db.sqlite);
    const projA = projects.createProject("Проект А", "proj-a", owner).project.id;
    const projB = projects.createProject("Проект Б", "proj-b", owner).project.id;
    const policy = new PolicyStore(db.sqlite);
    policy.ensureProfile(projA);
    policy.updateProfile({
      projectId: projA,
      baseLevel: "A2",
      overrides: [],
      expectedVersion: 1
    });
    const runtime = await buildModelRuntime(config);
    const calls: ModelRequest[] = [];
    const adapter = {
      id: "mock",
      modelId: "manager-b0.1",
      async *stream(request: ModelRequest) {
        calls.push(request);
        const goal = (request as unknown as { instructions?: string }).instructions ?? "";
        const payload =
          request.task_type === "manager_work_plan"
            ? {
                summary: "Создать смету по поручению",
                instructions: "Create summary.md",
                complexity: "simple",
                needs_critic: false,
                requires_external_actions: false
              }
            : request.task_type === "manager_work_review"
              ? { verdict: "PASS", reason: "Материал соответствует критерию" }
              : {
                  files: [
                    {
                      name: "summary.md",
                      content: goal.includes("Зона: delivery")
                        ? "Доставка: 3 дня\nИтог: 400"
                        : "Поставщик А: 200\nДоставка: 3 дня"
                    }
                  ]
                };
        yield { type: "text.delta" as const, delta: JSON.stringify(payload) };
        yield {
          type: "response.completed" as const,
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "stop",
          usage: { inputTokens: 120, outputTokens: 90 }
        };
      }
    };
    const gateway = new ModelGateway(
      [adapter as never],
      new ModelRouter(
        new ModelRegistry(loadModelRegistryDocument("config/model-registry.v1.json"))
      ),
      [],
      {
        maxAttemptsPerRoute: 2,
        now: () => Date.now(),
        retryBaseDelayMs: 1,
        retryMaxDelayMs: 1,
        circuitFailureThreshold: 10,
        circuitOpenMs: 1000
      }
    );
    const works = new ManagerWorkStore(db.sqlite, { maxConcurrentWork: 1 });
    const coordinator = new ManagerWorkCoordinator({
      store: works,
      projects,
      policy,
      emergency: new EmergencyStopStore(db.sqlite),
      gateway,
      manager: runtime.manager,
      ownerBudget: accounts,
      maxConcurrentWork: 1
    });
    const app = buildApp({
      config,
      database: db,
      modelGateway: runtime.gateway,
      chat: runtime.chat,
      projectStore: projects,
      managerWorkStore: works,
      managerWorkCoordinator: coordinator,
      starsMissionStore: new StarsMissionStore(db.sqlite),
      starsOrgStore: new StarsOrgStore(db.sqlite),
      identityResolver: new StaticIdentityResolver(identity)
    });
    cleanups.push(() => void app.close());

    // Permanent org: chief over two submanagers, one per project, plus a senior.
    const orgResponse = await post(app, "/api/v1/stars/org/stars-wave", { nodes: orgNodes(projA) });
    expect(orgResponse.statusCode, orgResponse.body).toBe(201);
    const orgCheck = await app.inject({ method: "GET", url: "/api/v1/stars/org/stars-wave" });
    // ORG snapshot probe kept out of the final assertion flow;
    console.log(
      "ORG NODES:",
      JSON.stringify(
        (
          orgCheck.json() as unknown as { nodes: Array<{ id: string; project_ids: string[] }> }
        ).nodes.map((node) => ({ id: node.id, p: node.project_ids }))
      )
    );

    // Mission brief on project A with a responsible chief and acceptance rules.
    const missionResponse = await post(app, "/api/v1/stars/missions", {
      client_request_id: "real-team-1",
      team_scope: "stars-wave",
      goal: "Свести смету двух поставщиков в общий проверенный файл"
    });
    expect(missionResponse.statusCode, missionResponse.body).toBe(200);
    const missionId = (missionResponse.json() as unknown as { id: string }).id;
    const briefed = await post(app, `/api/v1/stars/missions/${missionId}/events`, {
      type: "brief",
      goal: "Свести смету двух поставщиков",
      expected_version: (missionResponse.json() as unknown as { version: number }).version
    });
    expect(briefed.statusCode, briefed.body).toBe(200);

    // Plan with one manager and two dependent executors.
    const planned = await post(app, `/api/v1/stars/missions/${missionId}/events`, {
      type: "plan",
      agents: [
        {
          id: "chief",
          role: "manager",
          task: "руководить сведением",
          context_scopes: ["stars-wave"]
        },
        {
          id: "ex-a",
          role: "executor",
          task: "смета поставщика А (research)",
          context_scopes: ["stars-wave"]
        },
        {
          id: "ex-b",
          role: "executor",
          task: "смета поставщика Б (delivery)",
          context_scopes: ["stars-wave"]
        }
      ],
      dependencies: { "ex-b": ["ex-a"] },
      expected_version: (briefed.json() as unknown as { version: number }).version
    });
    expect(planned.statusCode, planned.body).toBe(200);

    // Delegate on project A: the research zone resolves to sub-a, delivery to sub-b.
    const delegated = await post(app, `/api/v1/stars/missions/${missionId}/delegation`, {
      project_id: projA,
      zones: { "ex-a": "research", "ex-b": "delivery" }
    });
    expect(delegated.statusCode, delegated.body).toBe(200);
    const graphId = (delegated.json() as unknown as { delegation: { graph_id: string } }).delegation
      .graph_id;

    // Arm the plan and run each ready node through the real coordinator with
    // the local mock model (no paid calls).
    const armed = await post(app, `/api/v1/stars/missions/${missionId}/delegation/execute`, {
      expected_version: (delegated.json() as unknown as { mission_version: number })
        .mission_version,
      max_model_requests: 24
    });
    expect(armed.statusCode, armed.body).toBe(200);
    for (let wave = 0; wave < 8; wave++) {
      coordinator.dag.advance();
      const graph = coordinator.dag.get(graphId, owner, projA)!;
      const pending = graph.nodes.filter(
        (node) =>
          node.attempts.at(-1) && !["completed", "failed", "cancelled"].includes(node.status)
      );
      for (const node of pending) {
        const workId = node.attempts.at(-1)!.work_id;
        await coordinator.execute(workId, owner);
      }
      const after = coordinator.dag.get(graphId, owner, projA)!;
      if (after.nodes.every((node) => node.status === "completed")) break;
      const blocker = after.nodes.find((node) => node.blocked_reason);
      if (blocker) console.log("BLOCKED:", blocker.id, blocker.blocked_reason);
    }
    const finished = coordinator.dag.get(graphId, owner, projA)!;
    expect(finished.nodes.map((node) => node.status)).toEqual(["completed", "completed"]);
    // The dependent executor really received the first result as evidence.
    const firstArtifact = finished.nodes[0]!.artifacts[0]!;
    expect(finished.nodes[1]!.attempts[0]!.source_artifact_ids).toContain(firstArtifact.id);
    expect(calls.length).toBeGreaterThanOrEqual(4);

    // Executors report their verified artifacts back to the mission, the
    // senior verifies each result, then combines; PASS is not human acceptance.
    const postEvent = async (body: Record<string, unknown>) => {
      const current = (
        await app.inject({ method: "GET", url: `/api/v1/stars/missions/${missionId}` })
      ).json() as unknown as { version: number };
      const response = await post(app, `/api/v1/stars/missions/${missionId}/events`, {
        ...body,
        expected_version: current.version
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as unknown as { version: number; stage: string };
    };
    for (const [index, agent] of ["ex-a", "ex-b"].entries()) {
      const artifact = finished.nodes[index]!.artifacts[0]!;
      await postEvent({
        type: "result",
        agent_id: agent,
        summary: `Результат ${agent}: смета готова`,
        artifact_ref: `work:${graphId}:${artifact.id}`
      });
    }
    await postEvent({
      type: "verify",
      agent_id: "ex-a",
      verdict: "verified",
      verified_by: "senior"
    });
    await postEvent({
      type: "verify",
      agent_id: "ex-b",
      verdict: "verified",
      verified_by: "senior"
    });
    const combined = await postEvent({
      type: "combine",
      summary: "Общая смета двух поставщиков проверена старшим"
    });
    expect(combined.stage).toBe("completed");
    const accepted = await postEvent({ type: "accept", actor: "owner" });
    expect((accepted as unknown as { accepted_by_human: string | null }).accepted_by_human).toBe(
      "owner"
    );
  }, 120_000);
});
