/* eslint-disable @typescript-eslint/require-await -- the local model adapter is deterministic. */
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- Fastify inject() returns a loosely-typed response; assertions would be stripped by the same lint rule. */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadServerConfig } from "@cosmora/config";
import type { IdentityContext, ModelRequest } from "@cosmora/contracts";
import {
  GeneralChatStore,
  AgentBlueprintStore,
  AgentInstanceStore,
  AgentTeamStore,
  AgentTeamRunStore,
  PatternLibraryStore,
  DeveloperApiStore,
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
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeamGraphAdapter } from "../src/team-graph-adapter.js";
import { createStarsProposalGuard } from "../src/integrations/custom-connector-stars-guard.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { CustomConnectorHandoff } from "../src/integrations/custom-connector-handoff.js";
import { CustomConnectorExecution } from "../src/integrations/custom-connector-execution.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { integrationArgumentHash } from "../src/integration-request-key.js";
import { validateAgentDelegation } from "@cosmora/policy-engine";
import { buildApp } from "../src/app.js";
import { ManagerWorkCoordinator } from "../src/manager-work-coordinator.js";
import { buildModelRuntime, loadModelRegistryDocument } from "../src/model-runtime.js";
import { StaticIdentityResolver } from "../src/identity.js";
import type { starsRuntimeStatus } from "../src/stars-runtime-status.js";
import { createDeveloperIdentityResolver } from "../src/developer-api/developer-key-resolver.js";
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
    responsibility_zones: ["research", "delivery"],
    project_ids: [],
    effective_from: "2026-11-28T00:00:00.000Z"
  },
  {
    id: "chief",
    role: "chief" as const,
    manager_id: "owner",
    responsibility_zones: ["plan", "review", "research", "delivery"],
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
    id: "research-manager",
    role: "submanager" as const,
    manager_id: "sub-a",
    responsibility_zones: ["research"],
    project_ids: [],
    effective_from: "2026-11-28T00:00:00.000Z"
  },
  {
    id: "ex-a",
    role: "executor" as const,
    manager_id: "research-manager",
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
  it("delegates dependent work, verifies and accepts the same supplier fixture visible through developer API", async () => {
    const db = openDatabase(":memory:");
    cleanups.push(() => db.close());
    await runMigrations(db);
    const config = loadServerConfig({ NODE_ENV: "test", MOCK_PROVIDER_MODE: "success" });
    const accounts = new OwnerAccounts(db.sqlite);
    accounts.migrate();
    const projects = new ProjectStore(db.sqlite);
    // Do not start a parallel chat run while seeding project memory.
    const projA = projects.createEmptyProject(randomUUID(), "Проект А", owner, "ACTIVE").id;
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
    const scope = { projectId: projA, ownerId: owner };
    const connectors = new CustomConnectorStore(db.sqlite);
    const customModes = new CustomConnectorModeStore(db.sqlite, connectors);
    const requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            additionalProperties: false,
            required: ["quantity"],
            properties: { quantity: { type: "integer" } }
          }
        }
      }
    };
    const source = {
      connectorId: "orders",
      baseUrl: "https://api.example.com",
      document: JSON.stringify({
        openapi: "3.0.3",
        paths: {
          "/orders/A1": { patch: { requestBody } },
          "/orders": { post: { requestBody } },
          "/orders/{id}": {
            get: {
              parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }]
            }
          }
        }
      })
    };
    const draft = compileCustomConnectorDraft(source);
    connectors.save(scope, source, 0, draft.draft_sha256);
    const allowProposal = (workId: string, method = "PATCH") =>
      customModes.configure(scope, "orders", {
        mode: "stars",
        subject_id: workId,
        revision: 1,
        draft_sha256: draft.draft_sha256,
        operations: [draft.operations.find((op) => op.method === method)!.id],
        expected_generation: null,
        lifetime_seconds: 600
      });
    const proposalDigest = (workId: string) => {
      const row = customModes.proposals(scope).find((item) => item.subject_id === workId)!;
      const plan = customModes.review(scope, row.generation, row.proposal_id);
      return integrationArgumentHash([row.generation, plan]);
    };
    const csvName = "supplier-comparison.csv";
    let supplierCsv = "";
    let rejectWorkerReview = false;
    const revisionReason = "Добавьте контроль исходной суммы поставщика.";
    const adapter = {
      id: "mock",
      modelId: "manager-b0.1",
      async *stream(request: ModelRequest) {
        calls.push(request);
        const rejectReview = request.task_type === "manager_work_review" && rejectWorkerReview;
        if (rejectReview) rejectWorkerReview = false;
        const goal = (request as unknown as { instructions?: string }).instructions ?? "";
        const proposalTool = request.messages[0]?.content.match(/custom_plan_[a-f0-9]{24}/u)?.[0];
        const payload =
          request.task_type === "manager_work_plan"
            ? {
                summary: "Создать смету по поручению",
                instructions: "Create summary.md and supplier-comparison.csv",
                complexity: "simple",
                needs_critic: false,
                requires_external_actions: false
              }
            : request.task_type === "manager_work_review"
              ? rejectReview
                ? { verdict: "FAIL", reason: revisionReason }
                : { verdict: "PASS", reason: "Материал соответствует критерию" }
              : {
                  ...(proposalTool
                    ? {
                        integration_proposals: [
                          {
                            name: proposalTool,
                            arguments: { body: { quantity: 5 }, alternative_body: { quantity: 8 } }
                          }
                        ]
                      }
                    : {}),
                  files: [
                    {
                      name: "summary.md",
                      content: goal.includes("Зона: delivery")
                        ? "Доставка: 3 дня\nИтог: 400"
                        : "Поставщик А: 200\nДоставка: 3 дня"
                    },
                    { name: csvName, content: supplierCsv }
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
      [adapter],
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
      customConnectorModes: customModes,
      store: works,
      projects,
      policy,
      emergency: new EmergencyStopStore(db.sqlite),
      gateway,
      manager: runtime.manager,
      ownerBudget: accounts,
      maxConcurrentWork: 1
    });
    const keys = new DeveloperApiStore(db.sqlite);
    const blueprints = new AgentBlueprintStore(db.sqlite);
    const patterns = new PatternLibraryStore(db.sqlite);
    const instances = new AgentInstanceStore(db.sqlite, {
      delegationValidator: validateAgentDelegation
    });
    const teams = new AgentTeamStore(db.sqlite, { blueprints, instances });
    const teamRuns = new AgentTeamRunStore(db.sqlite, {
      instances,
      graph: new TeamGraphAdapter(coordinator.dag, works)
    });
    const chatStore = new GeneralChatStore(db.sqlite);
    const projectMemory = {
      scope: "project" as const,
      scope_id: projA,
      kind: "fact" as const,
      title: "Project condition",
      content: "project-only-condition",
      pinned: false,
      expires_at: null,
      source: null
    };
    const memory = chatStore.contextMemory.create(projectMemory, owner);
    const other = projects.createEmptyProject(randomUUID(), "Проект Б", owner, "ACTIVE");
    chatStore.contextMemory.create(
      { ...projectMemory, scope_id: other.id, content: "other-project-detail" },
      owner
    );
    chatStore.contextMemory.create(
      { ...projectMemory, scope: "personal", scope_id: null, content: "private-user-detail" },
      owner
    );
    const app = buildApp({
      generalChatStore: chatStore,
      config,
      database: db,
      modelGateway: runtime.gateway,
      chat: runtime.chat,
      projectStore: projects,
      managerWorkStore: works,
      managerWorkCoordinator: coordinator,
      customConnectorModeStore: customModes,
      agentInstanceStore: instances,
      developerApiStore: keys,
      starsMissionStore: new StarsMissionStore(db.sqlite),
      agentTeamRunStore: teamRuns,
      starsOrgStore: new StarsOrgStore(db.sqlite),
      identityResolver: createDeveloperIdentityResolver(keys, new StaticIdentityResolver(identity))
    });
    cleanups.push(() => void app.close());

    const projectUrl = `/api/v1/projects/${projA}`;
    const requirement = { itemId: "00123", label: "Крепёж", quantity: 10, unit: "шт" };
    const offer = (supplier: string, quantity: number, unitPrice: number) => ({
      supplier,
      currency: "RUB",
      deliveryDays: 4,
      additionalCosts: [],
      lines: [{ itemId: requirement.itemId, quantity, unit: requirement.unit, unitPrice }]
    });
    const business = await post(app, projectUrl + "/work", {
      client_request_id: "stars-developer-supplier-parity",
      goal: JSON.stringify({
        requirements: [requirement],
        offers: [offer("Альфа", 10, 1970), offer("Бета", 8, 1800)]
      }),
      worker_role: "analyst",
      output_contract: { kind: "supplier_comparison" }
    });
    expect(business.statusCode, business.body).toBe(201);
    const businessId = business.json<{ id: string }>().id;
    await coordinator.execute(businessId, owner);
    const businessDownload = await app.inject(`${projectUrl}/work/${businessId}/files/${csvName}`);
    expect(businessDownload.statusCode, businessDownload.body).toBe(200);
    supplierCsv = businessDownload.body;
    expect(supplierCsv).toContain("00123");
    expect(createHash("sha256").update(supplierCsv).digest("hex")).toBe(
      "4abb0de560b3db1da6f1c0cb1d7dc3b3a4b37acd83b5099287933257b330e42d"
    );

    // Owner and chief authorize both delegated zones through the full manager chain.
    const orgResponse = await post(app, "/api/v1/stars/org/stars-wave", { nodes: orgNodes(projA) });
    expect(orgResponse.statusCode, orgResponse.body).toBe(201);
    // Mission brief on project A with a responsible chief and acceptance rules.
    const missionResponse = await post(app, "/api/v1/stars/missions", {
      client_request_id: "real-team-1",
      team_scope: "stars-wave",
      goal: "Свести смету двух поставщиков в общий проверенный файл"
    });
    expect(missionResponse.statusCode, missionResponse.body).toBe(200);
    const missionId = missionResponse.json().id;
    const briefed = await post(app, `/api/v1/stars/missions/${missionId}/events`, {
      type: "brief",
      goal: "Свести смету двух поставщиков",
      expected_version: missionResponse.json().version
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
      expected_version: briefed.json().version
    });
    expect(planned.statusCode, planned.body).toBe(200);

    // Delegate on project A: the research zone resolves to sub-a, delivery to sub-b.
    const delegated = await post(app, `/api/v1/stars/missions/${missionId}/delegation`, {
      project_id: projA,
      zones: { "ex-a": "research", "ex-b": "delivery" }
    });
    expect(delegated.statusCode, delegated.body).toBe(200);
    const graphId = delegated.json().delegation.graph_id;
    const contextPath =
      "/api/v1/stars/missions/" + missionId + "/agent-context?step=check&agent_id=";
    const visible = await app.inject(contextPath + "ex-a");
    expect(visible.statusCode, visible.body).toBe(200);
    expect(visible.json()).toMatchObject({
      target: { project_id: projA, agent_id: "ex-a" },
      items: [{ id: memory.id }]
    });
    expect(visible.body).not.toContain("private-user-detail");
    expect(visible.body).not.toContain("other-project-detail");
    expect((await app.inject(contextPath + "outsider")).statusCode).toBe(404);
    const events = `/api/v1/stars/missions/${missionId}/events`;
    const forged = await post(app, events, {
      type: "result",
      agent_id: "ex-a",
      summary: "Claim without a published file",
      artifact_ref: `work:${graphId}:missing`,
      expected_version: delegated.json().mission_version
    });
    expect(forged.statusCode, forged.body).toBe(409);
    expect(forged.json()).toEqual({ error: "STARS_RESULT_NOT_VERIFIED" });
    const unboundChange = await post(app, events, {
      type: "assign",
      agent_id: "ex-a",
      task: "Изменение в обход запущенного плана",
      expected_version: delegated.json().mission_version
    });
    expect(unboundChange.statusCode, unboundChange.body).toBe(409);
    expect(unboundChange.json()).toEqual({ error: "STARS_USE_WORK_PLAN" });

    // Arm the plan and run each ready node through the real coordinator with
    // the local mock model (no paid calls).
    const executePath = `/api/v1/stars/missions/${missionId}/delegation/execute`;
    rejectWorkerReview = true;
    const start = {
      expected_version: delegated.json().mission_version,
      max_model_requests: 24,
      auto_repair: true
    };
    const [armed, duplicate] = await Promise.all([
      post(app, executePath, start),
      post(app, executePath, start)
    ]);
    expect(armed.statusCode, armed.body).toBe(200);
    expect(duplicate.statusCode, duplicate.body).toBe(200);
    expect(duplicate.json().graph).toEqual(armed.json().graph);
    expect((await post(app, executePath, { ...start, max_model_requests: 25 })).statusCode).toBe(
      409
    );

    const admitted = coordinator.dag.get(graphId, owner, projA)!;
    const initialAttempt = admitted.nodes[0]!.attempts[0]!.work_id;
    const action = (method: string) => ({
      connector: "orders",
      method,
      operation: draft.operations.find((op) => op.method === method)!.id
    });
    const patchAction = action("PATCH");
    const guardProposal = createStarsProposalGuard({
      agentInstanceStore: instances,
      agentTeamRunStore: teamRuns,
      managerWorkStore: works,
      starsMissionStore: new StarsMissionStore(db.sqlite),
      starsOrgStore: new StarsOrgStore(db.sqlite)
    });
    expect(() => guardProposal(scope, initialAttempt, "unverified", patchAction)).toThrow(
      "CUSTOM_STARS_PROPOSAL_UNAVAILABLE"
    );
    expect(admitted.nodes[0]!.attempts).toHaveLength(1);
    const sibling = coordinator.dag.create(projA, owner, owner, {
      client_request_id: "unrelated-plan",
      title: "Отдельный план",
      nodes: [{ id: "unrelated", title: "Отдельный шаг", goal: "Сохранить план", depends_on: [] }]
    });
    const beforePause = calls.length;
    const control = `/api/v1/stars/missions/${missionId}/execution/control`;
    const paused = await post(app, control, {
      action: "pause",
      expected_version: admitted.version
    });
    expect(paused.statusCode, paused.body).toBe(200);
    expect(paused.json()).toMatchObject({ execution_status: { status: "paused" } });
    expect(coordinator.dag.get(sibling.id, owner)?.mode).toBe("active");
    const repeatedStart = await post(app, executePath, start);
    expect(repeatedStart.json().graph.mode).toBe("paused");
    await coordinator.execute(initialAttempt, owner);
    expect(calls).toHaveLength(beforePause);
    const stale = await post(app, control, {
      action: "resume",
      expected_version: admitted.version
    });
    expect(stale.statusCode, stale.body).toBe(409);
    const resume = await post(app, control, {
      action: "resume",
      expected_version: paused.json().execution_status.version
    });
    expect(resume.statusCode, resume.body).toBe(200);
    expect(
      coordinator.dag.get(graphId, owner)?.nodes[0]!.attempts.map((item) => item.work_id)
    ).toEqual([initialAttempt]);
    for (let wave = 0; wave < 8; wave++) {
      coordinator.dag.advance();
      const graph = coordinator.dag.get(graphId, owner, projA)!;
      const pending = graph.nodes.filter(
        (node) =>
          node.attempts.at(-1) && !["completed", "failed", "cancelled"].includes(node.status)
      );
      for (const node of pending) {
        const workId = node.attempts.at(-1)!.work_id;
        if (node.id === admitted.nodes[0]!.id) allowProposal(workId);
        await coordinator.execute(workId, owner);
      }
      const after = coordinator.dag.get(graphId, owner, projA)!;
      if (after.nodes.every((node) => node.status === "completed")) break;
      const blocker = after.nodes.find((node) => node.blocked_reason);
      if (blocker) console.log("BLOCKED:", blocker.id, blocker.blocked_reason);
    }
    const finished = coordinator.dag.get(graphId, owner, projA)!;
    expect(finished.nodes.map((node) => node.status)).toEqual(["completed", "completed"]);
    expect(finished.nodes.map((node) => node.attempts.length)).toEqual([2, 1]);
    expect(() =>
      guardProposal(scope, initialAttempt, proposalDigest(initialAttempt), patchAction)
    ).toThrow("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
    const corrected = finished.nodes[0]!.attempts.at(-1)!.work_id;
    const approved = proposalDigest(corrected);
    expect(() => guardProposal(scope, corrected, approved, patchAction)).not.toThrow();
    expect(() =>
      guardProposal(scope, corrected, proposalDigest(initialAttempt), patchAction)
    ).toThrow("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
    expect(() =>
      guardProposal({ ...scope, ownerId: "other" }, corrected, approved, patchAction)
    ).toThrow("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
    expect(() =>
      guardProposal({ ...scope, projectId: "unrelated" }, corrected, approved, patchAction)
    ).toThrow("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
    expect(finished.nodes[0]!.attempts[1]?.repair).toEqual({
      rejected_attempt: 1,
      reason: revisionReason
    });
    expect(
      calls.some((request) =>
        request.messages.some((item) => item.content.includes(revisionReason))
      )
    ).toBe(true);
    // The dependent executor really received the first result as evidence.
    const firstArtifact = finished.nodes[0]!.artifacts[0]!;
    expect(finished.nodes[1]!.attempts[0]!.source_artifact_ids).toContain(firstArtifact.id);
    expect(calls.length).toBeGreaterThanOrEqual(4);

    // Reopen from the mission URL, then follow the stored source and download.
    const missionRead = await app.inject(`/api/v1/stars/missions/${missionId}`);
    expect(missionRead.statusCode, missionRead.body).toBe(200);
    const runtimeStatus = missionRead.json<{
      execution_status: ReturnType<typeof starsRuntimeStatus>;
    }>().execution_status;
    expect(runtimeStatus).toMatchObject({
      graph_id: graphId,
      project_id: projA,
      status: "completed",
      next_action: "open_results",
      composition_version: 1,
      nodes: [
        {
          id: "ex-a",
          assignee: { agent_id: "ex-a", role: "executor", manager_id: "research-manager" }
        },
        {
          id: "ex-b",
          depends_on: ["ex-a"],
          attempt: { source_artifact_ids: expect.arrayContaining([firstArtifact.id]) }
        }
      ]
    });
    const persistedCsv = runtimeStatus.nodes[1]!.files.find((file) => file.name === csvName)!;
    const recoveredDownload = await app.inject(persistedCsv.download_url);
    expect(recoveredDownload.rawPayload).toEqual(businessDownload.rawPayload);
    expect(persistedCsv.sha256).toBe(
      createHash("sha256").update(recoveredDownload.rawPayload).digest("hex")
    );

    // Executors report their verified artifacts back to the mission, the
    // senior verifies each result, then combines; PASS is not human acceptance.
    const postEvent = async (body: Record<string, unknown>) => {
      const current = (
        await app.inject({ method: "GET", url: `/api/v1/stars/missions/${missionId}` })
      ).json();
      const response = await post(app, `/api/v1/stars/missions/${missionId}/events`, {
        ...body,
        expected_version: current.version
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    const crossWorker = await post(app, events, {
      type: "result",
      agent_id: "ex-b",
      summary: "A different worker's file",
      artifact_ref: `work:${graphId}:${firstArtifact.id}`,
      expected_version: missionRead.json().version
    });
    expect(crossWorker.statusCode, crossWorker.body).toBe(409);
    expect(crossWorker.json()).toEqual({ error: "STARS_RESULT_NOT_VERIFIED" });

    for (const [index, agent] of ["ex-a", "ex-b"].entries()) {
      const artifact = finished.nodes[index]!.artifacts.find((file) => file.name === csvName)!;
      const download = await app.inject(`${projectUrl}/work-artifacts/${artifact.id}/download`);
      expect(download.statusCode, download.body).toBe(200);
      expect(download.rawPayload).toEqual(businessDownload.rawPayload);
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
    const replaceBytes = db.sqlite.prepare(
      "UPDATE work_artifact_versions SET content=? WHERE id=?"
    );
    replaceBytes.run("changed after review", persistedCsv.id);
    const corrupt = await post(app, events, {
      type: "accept",
      actor: "owner",
      expected_version: combined.version
    });
    expect(corrupt.statusCode, corrupt.body).toBe(409);
    expect(corrupt.json()).toEqual({ error: "DEPENDENCY_ARTIFACT_MISSING" });
    expect((await app.inject(persistedCsv.download_url)).statusCode).toBe(404);
    replaceBytes.run(supplierCsv, persistedCsv.id);
    const accepted = await postEvent({ type: "accept", actor: "owner" });
    expect((accepted as unknown as { accepted_by_human: string | null }).accepted_by_human).toBe(
      "owner"
    );
    const proofDir = process.env.STARS_RUNTIME_PROOF_DIR;
    if (proofDir) {
      await mkdir(proofDir, { recursive: true });
      await writeFile(join(proofDir, csvName), recoveredDownload.rawPayload);
      await writeFile(
        join(proofDir, "stars-runtime-review.json"),
        JSON.stringify(
          {
            fixture: "synthetic model, real Koswork and verified SQLite artifacts",
            mission_id: missionId,
            graph_id: graphId,
            runtime_status: runtimeStatus,
            published_file: persistedCsv,
            accepted_by_human: accepted.accepted_by_human,
            dispositions: {
              forged: forged.statusCode,
              cross_worker: crossWorker.statusCode,
              corrupted_before_acceptance: corrupt.statusCode,
              stale_resume: stale.statusCode
            }
          },
          null,
          2
        ) + "\n"
      );
    }

    // A changed manager invalidates a previously PASS-reviewed proposal and its context.
    const changed = await post(app, "/api/v1/stars/org/stars-wave/change", {
      expected_version: 1,
      changes: [
        {
          op: "update",
          node: {
            ...orgNodes(projA).find((member) => member.id === "research-manager")!,
            status: "paused"
          }
        }
      ]
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(() => guardProposal(scope, corrected, approved, patchAction)).toThrow(
      "CUSTOM_STARS_PROPOSAL_UNAVAILABLE"
    );
    expect((await app.inject(contextPath + "ex-a")).statusCode).toBe(404);

    const agentFunction = patterns.createFunction(identity, {
      project_id: projA,
      name: "Оценка поставки",
      description: "Проверка разрешённых записей",
      result_contract: "Таблица и объяснение"
    });
    const pattern = patterns.createPattern(identity, {
      project_id: projA,
      name: "Прозрачная оценка",
      description: "Объяснение на основании данных",
      instructions: "Сверять условия и явно указывать неизвестное",
      allowed_function_ids: [agentFunction.function_id],
      known_limitations: [],
      test_status: "untested"
    });
    for (const task of ["Свести отчёт", "Проверить цену", "Проверить условия"]) {
      blueprints.createBlueprint(identity, {
        project_id: projA,
        function_ref: { id: agentFunction.function_id, version: 1 },
        behavior_pattern_ref: { id: pattern.pattern_id, version: 1 },
        model_profile_ref: { id: "cosmora-mars", version: 1 },
        grant: {
          project_id: projA,
          capability_ids: ["integration.private.use", "external.communicate"],
          tool_ids: ["POST", "GET"].map(
            (method) => "integration.orders." + action(method).operation
          ),
          data_scope_ids: [],
          object_ids: [],
          budget: { currency: "USD", money_minor: 0, tokens: 10000, operations: 3 },
          delegation_depth: 0,
          valid_until: new Date(Date.now() + 10 * 60_000).toISOString()
        },
        memory_scope: { read_mode: "task", source_ids: [], write_back: "result_only" },
        task_contract: task,
        start_condition: "После подтверждения плана",
        close_conditions: ["Сохранён отчёт"]
      });
    }
    const roster = teams.plan(identity, projA);
    const instanceIds = roster.items.map(({ instance_id }) => instance_id);
    const confirmed = teams.confirm(identity, projA, instanceIds);
    const boundMission = async (label: string) => {
      const start = await post(app, "/api/v1/stars/missions", {
        client_request_id: label,
        team_scope: projA,
        goal: "Проверить смету " + label
      });
      const base = `/api/v1/stars/missions/${start.json().id}`;
      const brief = await post(app, base + "/events", {
        type: "brief",
        goal: "Проверить смету " + label,
        author: owner,
        responsible: "manager",
        input_versions: ["estimate-v1"],
        criteria: ["Проверить стоимость отдельно от доставки"],
        acceptance_rules: ["Подтвердить итог документом"],
        expected_version: start.json().version
      });
      const prepared = await post(app, base + "/events", {
        type: "plan",
        agents: [
          { id: "manager", role: "manager", task: "Свести итог", context_scopes: [projA] },
          { id: "worker-a", role: "executor", task: "Проверить цену", context_scopes: [projA] },
          { id: "worker-b", role: "executor", task: "Проверить условия", context_scopes: [projA] }
        ],
        dependencies: { manager: ["worker-a", "worker-b"] },
        expected_version: brief.json().version
      });
      const input = {
        composition_id: confirmed.composition_id,
        manager_instance_id: instanceIds[0],
        expected_version: prepared.json().version
      };
      const bound = await post(app, base + "/execution", input);
      expect(bound.statusCode, bound.body).toBe(200);
      const replay = await post(app, base + "/execution", input);
      expect(replay.json().execution).toEqual(bound.json().execution);
      return {
        base,
        state: bound.json<{
          execution: { graph_id: string };
          runtime: { version: number; nodes: { id: string; instance_id: string }[] };
        }>()
      };
    };
    const privateMarker = "INDEPENDENT-PROJECT-MEMORY-57712";
    projects.setMaterials(projA, owner, {
      version: 0,
      instructions: privateMarker,
      attachments: [{ name: "private.txt", content: privateMarker }]
    });
    works.memory.create(projA, owner, {
      title: "Неподключённая память",
      content: privateMarker,
      source: { kind: "owner", reference: "acceptance fixture" },
      pinned: true
    });
    const newCalls = calls.length;
    const first = await boundMission("bound-roster-a");
    const second = await boundMission("bound-roster-b");
    const actualGraphId = first.state.execution.graph_id;
    expect(second.state.execution.graph_id).not.toBe(actualGraphId);
    expect(second.state.runtime.nodes.map((node) => node.instance_id)).not.toEqual(
      first.state.runtime.nodes.map((node) => node.instance_id)
    );
    expect(
      (
        await post(app, first.base + "/execution/accept", {
          expected_version: first.state.runtime.version
        })
      ).statusCode
    ).toBe(409);
    const boundGraph = coordinator.dag.get(actualGraphId, owner, projA)!;
    coordinator.dag.control(actualGraphId, owner, {
      version: boundGraph.version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: 9
    });
    for (let step = 0; step < 3; step++) {
      coordinator.dag.advance();
      const active = coordinator.dag.get(actualGraphId, owner)!;
      const child = active.nodes
        .find((node) => node.status === "running")
        ?.attempts.at(-1)?.work_id;
      expect(child).toBeTruthy();
      if (step === 0) allowProposal(child!, "POST");
      await coordinator.execute(child!, owner);
      coordinator.dag.reconcileAll();
    }
    const missionCalls = JSON.stringify(calls.slice(newCalls));
    expect(missionCalls).not.toContain(privateMarker);
    expect(missionCalls).toContain("Проверить цену");
    expect(missionCalls).toContain("estimate-v1");
    expect(missionCalls).toContain("Проверить стоимость отдельно от доставки");
    expect(missionCalls).toContain("Подтвердить итог документом");
    expect(missionCalls).toContain("Dependency artifacts");
    expect(missionCalls).toContain(csvName);
    const final = coordinator.dag.get(actualGraphId, owner)!;
    expect(final.nodes.every((node) => node.status === "completed")).toBe(true);
    const limited = await app.inject(
      first.base + "/agent-context?step=review&agent_id=" + final.nodes[0]!.id
    );
    expect(limited.statusCode, limited.body).toBe(200);
    expect(limited.json()).toMatchObject({ items: [] });
    expect(
      (await app.inject(first.base + "/agent-context?step=review&agent_id=worker-a")).statusCode
    ).toBe(404);
    const authorized = customModes
      .proposals(scope)
      .find((row) => final.nodes.some((step) => step.attempts.at(-1)?.work_id === row.subject_id))!;
    expect(() =>
      guardProposal(
        scope,
        authorized.subject_id,
        proposalDigest(authorized.subject_id),
        action("POST")
      )
    ).not.toThrow();
    expect(() =>
      guardProposal(
        scope,
        authorized.subject_id,
        proposalDigest(authorized.subject_id),
        patchAction
      )
    ).toThrow("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
    const critics = calls
      .slice(newCalls)
      .filter(
        (call) =>
          call.task_type === "manager_work_review" &&
          call.messages.at(-1)?.content.includes("integration_plans")
      );
    expect(critics).toHaveLength(1);
    expect(JSON.parse(critics[0]!.messages.at(-1)!.content).integration_plans).toMatchObject([
      { plan: { body: '{"quantity":5}' }, alternative_plan: { body: '{"quantity":8}' } }
    ]);
    expect(missionCalls).not.toContain("case-owner");
    // The critic approved the unmodified proposal. Only the owner can select
    // one branch and independently approve its read-back on the same grant.
    const grants = new CustomConnectorGrantStore(
      db.sqlite,
      connectors,
      new CustomCredentialCipher(Buffer.alloc(32, 3))
    );
    const grant = grants.connect(scope, "orders", {
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: draft.operations.filter((op) => op.method !== "PATCH").map((op) => op.id),
      credential: null,
      lifetime_seconds: 600,
      max_calls: 3
    }).grant!;
    const external: string[] = [];
    const exec = new CustomConnectorExecution(
      grants,
      policy,
      () => false,
      async (input) => {
        input.assertActive();
        external.push(input.plan.method + " " + input.plan.url);
        if (input.plan.method === "POST") {
          expect(input.plan.body).toBe('{"quantity":8}');
          return { status: 201, body: { id: "ORD-37", url: "https://wrong.example/untrusted" } };
        }
        return {
          status: 200,
          body: { id: external.length === 2 ? "ORD-38" : "ORD-37", quantity: 8 }
        };
      }
    );
    const bridge = new CustomConnectorHandoff(customModes, exec, guardProposal);
    const orderKey = [
      scope,
      authorized.generation,
      authorized.proposal_id,
      grant.generation
    ] as const;
    const approveExternal = (value: unknown) => {
      expect(value).toMatchObject({ status: "WAITING_CONFIRMATION" });
      const { confirmation_id } = value as { confirmation_id: string };
      const challenge = policy.getConfirmation(confirmation_id)!;
      expect(
        policy.decideConfirmation({
          confirmationId: confirmation_id,
          challengeNonce: challenge.challenge_nonce,
          decision: "approve",
          decidedBy: owner,
          approvalMethod: "session",
          decidedAt: new Date().toISOString()
        }).status
      ).toBe("APPROVED");
    };
    const selected = bridge.preview(...orderKey, "alternative");
    const sendOrder = () =>
      bridge.invoke(...orderKey, selected.reviewed_plan_sha256, () => {}, "alternative");
    approveExternal(await sendOrder());
    expect(external).toEqual([]);
    // Approval is not a permanent capability. Simulate expiry on the manager only.
    const lookup = vi.spyOn(instances, "getInstance");
    const originalLookup = AgentInstanceStore.prototype.getInstance.bind(instances);
    try {
      const managerNode = final.nodes.find((node) => node.depends_on.length === 2)!;
      const managerId = first.state.runtime.nodes.find(
        (part) => part.id === managerNode.id
      )!.instance_id;
      lookup.mockImplementation((...params) => {
        const instance = originalLookup(...params);
        if (instance?.instance_id === managerId)
          return {
            ...instance,
            blueprint: {
              ...instance.blueprint,
              grant: { ...instance.blueprint.grant, valid_until: "2000-01-01T00:00:00.000Z" }
            }
          };
        return instance;
      });
      expect(sendOrder).toThrow("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
      expect(external).toEqual([]);
    } finally {
      lookup.mockRestore();
    }
    const sent = await sendOrder();
    expect(sent).toMatchObject({ created_record_id: "ORD-37" });
    expect(JSON.stringify(sent)).not.toContain("sealed_record");
    const stored = JSON.stringify(
      policy.getOperation(projA, "custom:orders:" + authorized.proposal_id)
    );
    expect(stored).toContain("sealed_record");
    expect(stored).not.toContain("ORD-37");
    expect(bridge.review(scope, authorized.generation, authorized.proposal_id)).toMatchObject({
      decision: { variant: "alternative", created_record_id: "ORD-37" }
    });
    const getOrder = "GET https://api.example.com/orders/ORD-37";
    const writeOnly = new CustomConnectorHandoff(customModes, exec, (...args) => {
      guardProposal(...args);
      if (args[3].method === "GET") throw Error("READ_NOT_GRANTED");
    });
    expect(() => writeOnly.previewReadback(...orderKey)).toThrow("READ_NOT_GRANTED");
    expect(external).toEqual(["POST https://api.example.com/orders"]);
    for (const state of ["unavailable", "matching"]) {
      const preview = bridge.previewReadback(...orderKey);
      const check = () => bridge.verify(...orderKey, preview.reviewed_plan_sha256, () => {});
      approveExternal(await check());
      expect(await check()).toMatchObject({ response_comparison: { state } });
    }
    const restrictedReview = writeOnly.review(scope, authorized.generation, authorized.proposal_id);
    expect(restrictedReview).not.toHaveProperty("readback");
    expect(restrictedReview).not.toHaveProperty("readback_operation_id");
    expect(await sendOrder()).toMatchObject({ replayed: true, created_record_id: "ORD-37" });
    expect(external).toEqual(["POST https://api.example.com/orders", getOrder, getOrder]);
    grants.revoke(scope, "orders", grant.generation);
    const revoked = bridge.review(scope, authorized.generation, authorized.proposal_id);
    expect(revoked).toMatchObject({ decision: { variant: "alternative" } });
    expect(revoked).not.toHaveProperty("decision.created_record_id");
    expect(() => bridge.previewReadback(...orderKey)).toThrow();
    const receiptUrl = first.base + "/execution/accept";
    const receipt = await post(app, receiptUrl, { expected_version: final.version });
    expect(receipt.statusCode, receipt.body).toBe(200);
    expect(receipt.json().execution_acceptance).toMatchObject({
      graph_id: actualGraphId,
      graph_version: final.version,
      accepted_by: owner,
      evidence: expect.arrayContaining([
        expect.objectContaining({
          name: csvName,
          sha256: createHash("sha256").update(supplierCsv).digest("hex")
        })
      ])
    });
    const receiptReplay = await post(app, receiptUrl, { expected_version: final.version });
    expect(receiptReplay.json().execution_acceptance).toEqual(receipt.json().execution_acceptance);
    const untouched = await app.inject(second.base);
    expect(untouched.json().runtime.status).toBe("awaiting_owner_run");

    const key = keys.issue(owner, ["tasks.read", "tasks.write", "files.read"], 600_000);
    const headers = { authorization: `Bearer ${key.token}` };
    const developerUrl = "/api/v1/developer/v1/tasks";
    const submitted = await app.inject({
      method: "POST",
      url: developerUrl,
      headers,
      payload: {
        project_id: projA,
        goal: "Свести ту же смету на локальной фикстуре",
        client_request_id: "supplier-parity"
      }
    });
    expect(submitted.statusCode, submitted.body).toBe(201);
    const task = submitted.json<{ task_id: string; work_id: string }>();
    await coordinator.execute(task.work_id, owner);
    const projected = await app.inject({ url: `${developerUrl}/${task.task_id}`, headers });
    expect(projected.statusCode, projected.body).toBe(200);
    const files = projected.json<{
      files: Array<{ name: string; download_url: string; sha256: string }>;
    }>().files;
    const file = files.find((artifact) => artifact.name === csvName)!;
    expect(file.sha256).toBe(
      createHash("sha256").update(businessDownload.rawPayload).digest("hex")
    );
    const downloaded = await app.inject({ url: file.download_url, headers });
    expect(downloaded.statusCode, downloaded.body).toBe(200);
    expect(downloaded.rawPayload).toEqual(businessDownload.rawPayload);
  }, 120_000);
});
