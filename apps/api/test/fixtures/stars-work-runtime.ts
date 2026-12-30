/* eslint-disable @typescript-eslint/require-await -- the local model adapter is deterministic. */
import { randomUUID } from "node:crypto";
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
  StarsOrgStore
} from "@cosmora/db";
import { connectorDatabase } from "./isolated-connector-database.js";
import { ModelGateway, ModelRegistry, ModelRouter } from "@cosmora/model-gateway";
import { expect, onTestFinished } from "vitest";
import { TeamGraphAdapter } from "../../src/team-graph-adapter.js";
import { createStarsProposalGuard } from "../../src/integrations/custom-connector-stars-guard.js";
import { CustomConnectorModeStore } from "../../src/integrations/custom-connector-mode-store.js";
import { CustomConnectorStore } from "../../src/integrations/custom-connector-store.js";
import { compileCustomConnectorDraft } from "../../src/integrations/custom-connector-draft.js";
import { integrationArgumentHash } from "../../src/integration-request-key.js";
import { validateAgentDelegation } from "@cosmora/policy-engine";
import { buildApp } from "../../src/app.js";
import { ManagerWorkCoordinator } from "../../src/manager-work-coordinator.js";
import { buildModelRuntime, loadModelRegistryDocument } from "../../src/model-runtime.js";
import { StaticIdentityResolver } from "../../src/identity.js";
import { createDeveloperIdentityResolver } from "../../src/developer-api/developer-key-resolver.js";
import { AccountStore as OwnerAccounts } from "../../src/account-settings/account-store.js";

export const owner = "stars-owner";
const identity: IdentityContext = {
  owner_id: owner,
  actor_id: owner,
  actor_kind: "owner",
  session_id: "test",
  assurance: "local",
  authenticated_at: "2026-11-28T00:00:00.000Z"
} as IdentityContext;
export const post = (app: Awaited<ReturnType<typeof buildApp>>, url: string, body: unknown) =>
  app.inject({ method: "POST", url, payload: body as never });

export type StarsExample = {
  title: string;
  input: string;
  criteria: string;
  tasks: [string, string, string];
  methods: string[];
};

export async function starsWorkRuntime(
  source: { baseUrl: string; connectorId: string; document: string },
  respond: (request: ModelRequest) => unknown
) {
  const db = await connectorDatabase();
  onTestFinished(() => db.close());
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
  const draft = compileCustomConnectorDraft(source);
  connectors.save(scope, source, 0, draft.draft_sha256);
  const allowProposal = (workId: string, method = "PATCH") =>
    customModes.configure(scope, source.connectorId, {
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
  const adapter = {
    id: "mock",
    modelId: "manager-b0.1",
    async *stream(request: ModelRequest) {
      calls.push(request);
      const payload = respond(request);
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
    new ModelRouter(new ModelRegistry(loadModelRegistryDocument("config/model-registry.v1.json"))),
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
  onTestFinished(async () => {
    await app.close();
  });

  const guardProposal = createStarsProposalGuard({
    agentInstanceStore: instances,
    agentTeamRunStore: teamRuns,
    managerWorkStore: works,
    starsMissionStore: new StarsMissionStore(db.sqlite),
    starsOrgStore: new StarsOrgStore(db.sqlite)
  });
  const action = (method: string) => ({
    connector: source.connectorId,
    method,
    operation: draft.operations.find((op) => op.method === method)!.id
  });
  const prepareTeam = (example: StarsExample) => {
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
    for (const task of example.tasks) {
      blueprints.createBlueprint(identity, {
        project_id: projA,
        function_ref: { id: agentFunction.function_id, version: 1 },
        behavior_pattern_ref: { id: pattern.pattern_id, version: 1 },
        model_profile_ref: { id: "cosmora-mars", version: 1 },
        grant: {
          project_id: projA,
          capability_ids: ["integration.private.use", "external.communicate"],
          tool_ids: example.methods.map(
            (method) => "integration." + source.connectorId + "." + action(method).operation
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
    // The store does not guarantee that the first item is the manager.
    const managerId = roster.items.find(
      (line) => line.blueprint.task_contract === example.tasks[0]
    )!.instance_id;
    const instanceIds = roster.items.map(({ instance_id }) => instance_id);
    const confirmed = teams.confirm(identity, projA, instanceIds);
    const instanceByTask = (task: string) =>
      roster.items.find((item) => item.blueprint.task_contract === task)!.instance_id;
    return { confirmed, managerId, instanceByTask };
  };
  const createTeam = (example: StarsExample) => {
    const { confirmed, managerId } = prepareTeam(example);
    const boundMission = async (label: string) => {
      const start = await post(app, "/api/v1/stars/missions", {
        client_request_id: label,
        team_scope: projA,
        goal: example.title + " " + label
      });
      const base = `/api/v1/stars/missions/${start.json<{ id: string }>().id}`;
      const brief = await post(app, base + "/events", {
        type: "brief",
        goal: example.title + " " + label,
        author: owner,
        responsible: "manager",
        input_versions: [example.input],
        criteria: [example.criteria],
        acceptance_rules: ["Подтвердить итог документом"],
        expected_version: start.json<{ version: number }>().version
      });
      const prepared = await post(app, base + "/events", {
        type: "plan",
        agents: [
          { id: "manager", role: "manager", task: example.tasks[0], context_scopes: [projA] },
          { id: "worker-a", role: "executor", task: example.tasks[1], context_scopes: [projA] },
          { id: "worker-b", role: "executor", task: example.tasks[2], context_scopes: [projA] }
        ],
        dependencies: { manager: ["worker-a", "worker-b"] },
        expected_version: brief.json<{ version: number }>().version
      });
      const input = {
        composition_id: confirmed.composition_id,
        manager_instance_id: managerId,
        expected_version: prepared.json<{ version: number }>().version
      };
      const bound = await post(app, base + "/execution", input);
      expect(bound.statusCode, bound.body).toBe(200);
      const replay = await post(app, base + "/execution", input);
      expect(replay.json<{ execution: unknown }>().execution).toEqual(
        bound.json<{ execution: unknown }>().execution
      );
      return {
        base,
        state: bound.json<{
          execution: { graph_id: string };
          runtime: { version: number; nodes: { id: string; instance_id: string }[] };
        }>()
      };
    };

    return boundMission;
  };
  return {
    db,
    projects,
    projA,
    policy,
    calls,
    scope,
    connectors,
    customModes,
    draft,
    allowProposal,
    proposalDigest,
    works,
    coordinator,
    keys,
    instances,
    memory,
    other,
    app,
    guardProposal,
    action,
    prepareTeam,
    createTeam
  };
}
