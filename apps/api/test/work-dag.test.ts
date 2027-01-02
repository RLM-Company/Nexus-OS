import { loadServerConfig } from "@cosmora/config";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  IdentityContext,
  OrganizationMeeting,
  ModelRequest,
  StarsOrganizationInput,
  WorkDag,
  WorkDagNodeInput,
  WorkOwnerBudget
} from "@cosmora/contracts";
import {
  canAutoEvaluateOrganizationInitiative,
  canProposeOrganizationInitiative,
  validateOrganizationTaskPlan
} from "@cosmora/core";
import {
  AgentBlueprintStore,
  AgentInstanceStore,
  AgentTeamRunStore,
  AgentTeamStore,
  PatternLibraryStore,
  StarsMissionStore,
  StarsOrgStore,
  OwnerSkillStore,
  EmergencyStopStore,
  ManagerWorkStore,
  openDatabase,
  PolicyStore,
  ProjectStore,
  ProjectMembershipStore,
  ProjectAutomationStore,
  runMigrations
} from "@cosmora/db";
import {
  GatewayRunError,
  ModelGateway,
  ModelRegistry,
  ModelRouter,
  type ModelProviderAdapter,
  type ProviderStreamEvent
} from "@cosmora/model-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { ManagerWorkCoordinator } from "../src/manager-work-coordinator.js";
import { buildModelRuntime, loadModelRegistryDocument } from "../src/model-runtime.js";
import { AccountStore } from "../src/account-settings/account-store.js";
import { ProjectAutomation } from "../src/project-automation.js";
import { ProjectKnowledge } from "../src/project-knowledge.js";
import { TeamGraphAdapter } from "../src/team-graph-adapter.js";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { collectStarsWatch, starsWatch } from "../src/stars-watch.js";
import { registerWorkDagRoutes } from "../src/work-dag-routes.js";
import Fastify from "fastify";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const owner = "local-owner";
const nodes: WorkDagNodeInput[] = [
  { id: "brief", title: "Brief", goal: "Create an exact brief", depends_on: [] },
  {
    id: "document",
    title: "Document",
    goal: "Use the brief to create the document",
    depends_on: ["brief"]
  },
  { id: "independent", title: "Independent", goal: "Create an independent file", depends_on: [] }
];
async function fixture(
  options: {
    path?: string;
    maxConcurrentWork?: number;
    ownerBudget?: WorkOwnerBudget;
    onCall?: (request: ModelRequest, signal: AbortSignal) => Promise<void>;
    output?: (request: ModelRequest) => unknown;
  } = {}
) {
  const cap = options.maxConcurrentWork ?? 1;
  const db = openDatabase(options.path ?? ":memory:");
  let closed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      db.close();
    }
  };
  cleanups.push(close);
  await runMigrations(db);
  const accountStore = new AccountStore(db.sqlite);
  accountStore.migrate();
  const store = new ManagerWorkStore(db.sqlite, { maxConcurrentWork: cap }),
    projects = new ProjectStore(db.sqlite),
    policy = new PolicyStore(db.sqlite),
    emergency = new EmergencyStopStore(db.sqlite);
  const project = projects.createProject("DAG", "source").project;
  policy.ensureProfile(project.id);
  policy.updateProfile({
    projectId: project.id,
    baseLevel: "A2",
    overrides: [],
    expectedVersion: 1
  });
  const calls: ModelRequest[] = [];
  const adapter: ModelProviderAdapter = {
    id: "mock",
    modelId: "manager-b0.1",
    async *stream(request, signal): AsyncGenerator<ProviderStreamEvent> {
      calls.push(request);
      await options.onCall?.(request, signal);
      yield {
        type: "text.delta",
        delta: JSON.stringify(
          options.output?.(request) ??
            (request.task_type === "manager_work_plan"
              ? {
                  summary: "Create complete file",
                  instructions: "Create result.md",
                  complexity: "simple",
                  needs_critic: false,
                  requires_external_actions: false
                }
              : request.task_type === "manager_work_review"
                ? { verdict: "PASS", reason: "Fixture content review" }
                : {
                    files: [
                      { name: "result.md", content: "# Exact\nDependency evidence in a real file" }
                    ]
                  })
        )
      };
      yield {
        type: "response.completed",
        provider: "mock",
        model: "manager-b0.1",
        finishReason: "stop",
        usage: { inputTokens: 100, outputTokens: 80 }
      };
    }
  };
  const config = loadServerConfig({ NODE_ENV: "test" });
  const runtime = await buildModelRuntime(config);
  const gateway = new ModelGateway(
    [adapter],
    new ModelRouter(new ModelRegistry(loadModelRegistryDocument("config/model-registry.v1.json"))),
    [],
    {
      maxAttemptsPerRoute: 5,
      now: () => Date.now(),
      retryBaseDelayMs: 1,
      retryMaxDelayMs: 1,
      circuitFailureThreshold: 10,
      circuitOpenMs: 1000
    }
  );
  const deps = {
    store,
    projects,
    policy,
    emergency,
    gateway,
    manager: runtime.manager,
    ownerBudget: options.ownerBudget ?? accountStore,
    maxConcurrentWork: cap
  };
  const coordinator = new ManagerWorkCoordinator(deps),
    dag = coordinator.dag;
  const create = () =>
    dag.create(project.id, owner, owner, { client_request_id: "plan", title: "My plan", nodes });
  async function execute(graph: WorkDag, node: string) {
    const latest = dag.get(graph.id, owner)!;
    const queued = dag.control(graph.id, owner, {
      version: latest.version,
      action: "run",
      node_id: node
    });
    const child = queued.nodes.find((n) => n.id === node)!.attempts.at(-1)!;
    await coordinator.execute(child.work_id, owner);
    return dag.get(graph.id, owner)!;
  }
  return {
    db,
    close,
    store,
    projects,
    project,
    policy,
    coordinator,
    dag,
    create,
    execute,
    calls,
    deps,
    config
  };
}

function organizationStageConfig(): StarsOrganizationInput {
  return {
    name: "Team",
    autonomy: "A2",
    departments: [{ id: "d", name: "Development", parent_id: null, autonomy: "A2" }],
    participants: [{ id: "p", name: "Developer", kind: "agent", autonomy: "A2" }],
    assignments: [
      {
        id: "a",
        participant_id: "p",
        department_id: "d",
        manager_assignment_id: null,
        role: "executor",
        title: "Developer",
        autonomy: "A2"
      }
    ]
  };
}

it("stages an owner-confirmed organization plan without dispatch or generic Work bypass", async () => {
  const f = await fixture();
  const orgStore = new StarsOrgStore(f.db.sqlite);
  const config = organizationStageConfig();
  const org = orgStore.createOrganization(owner, owner, "execution-stage", config);
  const plan = orgStore.createOrganizationTaskPlan(
    org.team_scope,
    owner,
    owner,
    {
      client_request_id: "plan-stage",
      expected_version: org.version,
      title: "Organization release",
      nodes: nodes.map((node) => ({ ...node, assignment_id: "a" }))
    },
    validateOrganizationTaskPlan
  );
  const app = Fastify();
  let identity: IdentityContext = {
    owner_id: owner,
    actor_id: owner,
    actor_kind: "owner",
    assurance: "local",
    session_id: owner,
    authenticated_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString()
  };
  try {
    registerStarsMissionRoutes({
      app,
      store: new StarsMissionStore(f.db.sqlite),
      orgStore,
      dag: f.dag,
      identityFor: () => identity
    });
    const url =
      "/api/v1/stars/organizations/" +
      encodeURIComponent(org.team_scope) +
      "/task-plans/" +
      plan.id +
      "/stage";
    const payload = {
      project_id: f.project.id,
      expected_organization_version: org.version,
      expected_plan_version: plan.version,
      confirm: true
    };
    const stage = (body: typeof payload = payload) =>
      app.inject({ method: "POST", url, payload: body });
    expect((await stage({ ...payload, project_id: "missing" })).statusCode).toBe(404);
    const response = await stage();
    expect(response.statusCode).toBe(200);
    const receipt = response.json<{ graph_id: string; execution_enabled: boolean }>();
    expect(receipt.execution_enabled).toBe(false);
    expect((await stage()).json()).toEqual(receipt);
    const graph = f.dag.get(receipt.graph_id, owner, f.project.id)!;
    expect(graph.organization_stage?.assignments).toHaveLength(nodes.length);
    expect(graph.organization_stage?.assignments[0]).toEqual({
      node_id: "brief",
      assignment_id: "a",
      participant_id: "p",
      effective_autonomy_ceiling: "A2"
    });
    expect(graph.nodes.every((node) => node.status === "blocked" && !node.attempts.length)).toBe(
      true
    );
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run_plan",
        acknowledge_cost: true
      })
    ).toThrow("ORGANIZATION_STAGE_LOCKED");
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run",
        node_id: "brief"
      })
    ).toThrow("ORGANIZATION_STAGE_LOCKED");
    expect(() => f.dag.edit(graph.id, owner, graph.version, nodes)).toThrow(
      "ORGANIZATION_STAGE_LOCKED"
    );
    expect(() => f.dag.package(graph.id, owner, f.project.id)).toThrow("ORGANIZATION_STAGE_LOCKED");
    expect(() =>
      f.dag.create(f.project.id, owner, owner, {
        client_request_id: graph.client_request_id,
        title: graph.title,
        nodes
      })
    ).toThrow("ORGANIZATION_STAGE_LOCKED");
    f.dag.advance();
    expect(f.calls).toHaveLength(0);
    expect(f.store.list(f.project.id, owner)).toHaveLength(0);
    expect(f.store.dag.list(f.project.id, owner)).toHaveLength(1);
    orgStore.replaceOrganization(org.team_scope, owner, owner, org.version, {
      ...config,
      participants: config.participants.map((p) => ({ ...p, status: "paused" }))
    });
    expect((await stage()).statusCode).toBe(409);
    expect((await stage({ ...payload, expected_organization_version: 2 })).statusCode).toBe(409);
    identity = { ...identity, owner_id: "other", actor_id: "other" };
    expect((await stage()).statusCode).toBe(404);
    identity = { ...identity, owner_id: owner, actor_id: "worker" };
    expect((await stage()).statusCode).toBe(403);
  } finally {
    await app.close();
  }
});

it.each(["failed", "blocked", "awaiting_approval", "queue"] as const)(
  "Stars watch reports %s without exposing Work content or starting execution",
  async (kind) => {
    const f = await fixture({ maxConcurrentWork: 4 });
    vi.useFakeTimers({ toFake: ["Date"] });
    cleanups.push(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(new Date("2026-12-10T11:00:00.000Z"));
    const store = new StarsOrgStore(f.db.sqlite);
    const org = store.createOrganization(owner, owner, "watch", organizationStageConfig());
    const secret = "private-work-content";
    const plan = store.createOrganizationTaskPlan(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "watch-plan",
        expected_version: org.version,
        title: secret + " plan",
        nodes: Array.from(
          { length: kind === "queue" ? 4 : kind === "failed" ? 2 : 1 },
          (_, index) => ({
            id: "task-" + index,
            title: secret + " title " + index,
            goal: secret + " goal " + index,
            assignment_id: "a",
            depends_on: []
          })
        )
      },
      validateOrganizationTaskPlan
    );
    const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
    expect(graph.mode).toBe("active");
    const launch = (node: string) =>
      f.dag.dispatchOrganizationNode(
        f.project.id,
        owner,
        owner,
        graph.id,
        f.dag.get(graph.id, owner)!.version,
        node,
        plan,
        org
      );
    const read = () => starsWatch(store, owner, org.team_scope);
    const tick = (time: string) => {
      const now = `2026-12-10T${time}:00.000Z`;
      vi.setSystemTime(new Date(now));
      return collectStarsWatch(store, now);
    };
    starsWatch(store, owner, org.team_scope, {
      expected_version: 0,
      expected_organization_version: org.version,
      cadence: "normal"
    });
    const first = launch("task-0");
    if (kind === "queue") {
      launch("task-1");
      expect(tick("11:02")).toBe(0);
      expect(read().items).toEqual([]);
      launch("task-2");
    }
    const work = f.store.save(
      { ...first, status: kind === "queue" ? "running" : kind },
      secret + " event"
    );
    expect(work.request.goal).toContain(secret);
    expect(tick("11:04")).toBe(1);
    const state = read();
    expect(state.items).toMatchObject([
      { kind, participant_id: "p", assignment_id: "a", project_id: f.project.id }
    ]);
    if (kind === "queue") expect(state.items[0]).not.toHaveProperty("work_id");
    else expect(state.items[0]?.work_id).toBe(work.id);
    expect(JSON.stringify(state)).not.toContain(secret);
    expect(f.store.get(work.id, owner)).toEqual(work);
    expect(f.calls).toHaveLength(0);

    if (kind === "failed") {
      // A new failure must not bury an owner's scheduled reminder.
      const second = launch("task-1");
      f.store.save({ ...second, status: "failed" }, secret + " event");
      const due = "2026-12-10T11:30:00.000Z";
      store.createProactiveRule(
        org.team_scope,
        owner,
        owner,
        {
          client_request_id: "due",
          expected_organization_version: org.version,
          assignment_id: "a",
          title: "Weekly check",
          goal: secret,
          due_at: due,
          mode: "once"
        },
        canProposeOrganizationInitiative
      );
      vi.setSystemTime(new Date(due));
      expect(store.collectProactiveRules(due, canProposeOrganizationInitiative)).toBe(1);
      expect(tick("12:10")).toBe(1);
      const reminders = read();
      expect(reminders.items.map((item) => item.kind)).toEqual(["reminder", "failed"]);
      starsWatch(store, owner, org.team_scope, {
        action: "dismiss",
        id: reminders.items[0]!.id,
        expected_version: reminders.version,
        expected_organization_version: org.version
      });
      const current = f.dag.get(graph.id, owner)!;
      const archived = f.dag.archive(graph.id, owner, {
        expected_version: current.version,
        archived: true
      });
      expect(archived.archived_at).toBeTruthy();
    } else {
      if (kind === "queue")
        starsWatch(store, owner, org.team_scope, {
          action: "dismiss",
          id: state.items[0]!.id,
          expected_version: state.version,
          expected_organization_version: org.version
        });
      expect(f.coordinator.control(work.id, owner, work.version, "cancel")?.status).toBe(
        "cancelled"
      );
    }
    expect(read().items).toEqual([]);
    expect(tick("12:12")).toBe(0);
    expect(read().items).toEqual([]);
    if (kind === "queue") {
      launch("task-3");
      expect(tick("12:15")).toBe(1);
      expect(read().items).toMatchObject([{ kind: "queue" }]);
      expect(read().items[0]?.id).not.toBe(state.items[0]?.id);
    }
    expect(f.calls).toHaveLength(0);
  }
);

it.each([
  "complete",
  "case memory",
  "own personal",
  "private to network",
  "paired history",
  "private alternative",
  "indirect",
  "cut",
  "private",
  "revoke before claim",
  "revoke during model"
] as const)(
  "dispatches one organization node with an isolated worker and live revision fence: %s",
  async (scenario) => {
    let revoke: (() => void) | undefined;
    const paired = scenario === "paired history" || scenario === "private alternative";
    let savedCaseCount = 0;
    const sharing = [
      "paired history",
      "private alternative",
      "case memory",
      "own personal",
      "private to network",
      "indirect",
      "cut",
      "private"
    ].includes(scenario);
    const network = paired || ["indirect", "cut", "private"].includes(scenario);
    const personal = ["own personal", "private to network", "private"].includes(scenario);
    const f = await fixture({
      output: (req) =>
        sharing && req.task_type === "manager_work_draft"
          ? {
              files: [
                { name: "result.md", content: "Private report only 97531" },
                {
                  name: "stars-case.json",
                  content: JSON.stringify({
                    situation: "Check supplier",
                    action: paired && ++savedCaseCount === 1 ? "Guess totals" : "Audit totals",
                    outcome: "Discrepancy",
                    result: paired && savedCaseCount === 1 ? "failed" : "worked",
                    lesson:
                      paired && savedCaseCount === 1 ? "Avoid guesses" : "Check currency first"
                  })
                }
              ]
            }
          : undefined,
      onCall: () => {
        if (scenario === "revoke during model") {
          revoke?.();
          revoke = undefined;
        }
        return Promise.resolve();
      }
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const configuration: StarsOrganizationInput = {
      name: "Team",
      autonomy: "A2",
      departments: [{ id: "d", name: "Development", parent_id: null, autonomy: "A2" }],
      participants: [
        {
          id: "p",
          name: "Researcher",
          kind: "agent",
          autonomy: "A2",
          agent_profile: {
            function: "Research",
            behavior: "Check facts",
            goal: "Keep release estimates evidence based",
            instructions: "Use the supplied task only",
            lifetime: "permanent"
          }
        }
      ],
      assignments: [
        {
          id: "a",
          participant_id: "p",
          department_id: "d",
          manager_assignment_id: null,
          role: "executor",
          title: "Researcher",
          autonomy: "A2",
          instructions: "Cite evidence"
        }
      ]
    };
    if (network)
      for (const id of ["bridge", "peer"]) {
        configuration.participants.push({ ...configuration.participants[0]!, id, name: id });
        configuration.assignments.push({
          ...configuration.assignments[0]!,
          id: "job" + id,
          participant_id: id
        });
      }
    const org = orgStore.createOrganization(owner, owner, "dispatch", configuration);
    const canvas = {
      nodes: [],
      viewport: { zoom: 1, x: 0, y: 0 },
      edges: [
        { id: "first", from: "p", to: "bridge", kind: "chat" as const, label: "" },
        { id: "second", from: "peer", to: "bridge", kind: "collaboration" as const, label: "" }
      ]
    };
    if (network)
      orgStore.saveOrganizationCanvas(org.team_scope, owner, {
        expected_organization_version: org.version,
        expected_version: 0,
        canvas
      });
    const plan = orgStore.createOrganizationTaskPlan(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "dispatch-plan",
        expected_version: org.version,
        title: "Research",
        nodes: (paired
          ? [
              ...nodes,
              {
                id: "alternative",
                title: "Alternative",
                goal: "Verify using another method",
                depends_on: []
              }
            ]
          : nodes
        ).map((node) => ({
          ...node,
          ...(sharing && node.id === "independent" ? { goal: "Check supplier totals" } : {}),
          assignment_id: network && node.id === "independent" ? "jobpeer" : "a"
        }))
      },
      validateOrganizationTaskPlan
    );
    const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
    const app = Fastify();
    const identity: IdentityContext = {
      owner_id: owner,
      actor_id: owner,
      actor_kind: "owner",
      assurance: "local",
      session_id: owner,
      authenticated_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60_000).toISOString()
    };
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => identity
      });
      const url =
        "/api/v1/stars/organizations/" +
        encodeURIComponent(org.team_scope) +
        "/task-plans/" +
        plan.id +
        "/dispatch";
      const payload = {
        project_id: f.project.id,
        graph_id: graph.id,
        expected_graph_version: graph.version,
        expected_plan_version: plan.version,
        expected_organization_version: org.version,
        node_id: "brief",
        acknowledge_cost: true,
        confirm: true,
        ...(sharing
          ? {
              communication: {
                experience: personal ? "personal" : "network",
                recipient_assignment_ids: [],
                inbox_sequences: []
              }
            }
          : {})
      };
      const dispatch = (body: typeof payload = payload) =>
        app.inject({ method: "POST", url, payload: body });
      expect((await dispatch({ ...payload, acknowledge_cost: false })).statusCode).toBe(400);
      expect((await dispatch({ ...payload, node_id: "document" })).statusCode).toBe(409);
      const accepted = await dispatch();
      expect(accepted.statusCode).toBe(200);
      const receipt = accepted.json<{ work_id: string; status: string }>();
      expect(receipt.status).toBe("queued");
      expect((await dispatch()).json()).toEqual(accepted.json());
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      expect(f.calls).toHaveLength(0);
      const queued = f.store.get(receipt.work_id, owner)!;
      expect(queued.dag_binding?.task_only).toBe(true);
      expect(queued.dag_binding?.organization_dispatch).toBe(true);
      expect(queued.memory_snapshot).toBeUndefined();
      revoke = () => {
        orgStore.replaceOrganization(org.team_scope, owner, owner, org.version, {
          ...configuration,
          participants: configuration.participants.map((p) => ({ ...p, status: "paused" }))
        });
      };
      if (scenario === "revoke before claim") revoke();
      await f.coordinator.execute(receipt.work_id, owner);
      const work = f.store.get(receipt.work_id, owner)!;
      if (sharing) {
        expect(work.status, work.error_code ?? "").toBe("completed");
        expect(work.dag_binding?.organization_communication?.experience).toBe(
          personal ? "personal" : "network"
        );
        expect(
          (
            await dispatch({
              ...payload,
              communication: {
                experience: personal ? "network" : "personal",
                recipient_assignment_ids: [],
                inbox_sequences: []
              }
            })
          ).statusCode
        ).toBe(409);
        let alternativeId: string | undefined;
        if (paired) {
          const another = await dispatch({
            ...payload,
            node_id: "alternative",
            expected_graph_version: f.dag.get(graph.id, owner)!.version,
            communication: {
              experience: scenario === "private alternative" ? "personal" : "network",
              recipient_assignment_ids: [],
              inbox_sequences: []
            }
          });
          expect(another.statusCode, another.body).toBe(200);
          alternativeId = another.json<{ work_id: string }>().work_id;
          await f.coordinator.execute(alternativeId, owner);
          expect(f.store.get(alternativeId, owner)?.status).toBe("completed");
        }
        const second = await dispatch({
          ...payload,
          communication: {
            experience: scenario === "own personal" ? "personal" : "network",
            recipient_assignment_ids: [],
            inbox_sequences: []
          },
          node_id: "independent",
          expected_graph_version: f.dag.get(graph.id, owner)!.version
        });
        expect(second.statusCode, second.body).toBe(200);
        if (scenario === "cut")
          orgStore.saveOrganizationCanvas(org.team_scope, owner, {
            expected_organization_version: org.version,
            expected_version: 1,
            canvas: { ...canvas, edges: canvas.edges.slice(1) }
          });
        await f.coordinator.execute(second.json<{ work_id: string }>().work_id, owner);
        const turn = f.calls.filter((c) => c.task_type === "manager_work_draft")[paired ? 2 : 1]!;
        if (paired) {
          const result = JSON.parse(String(turn.messages[1]?.content)) as {
            past_cases: { source_work: string; approach: string; alternative_source?: string }[];
          };
          const warning = result.past_cases.find((item) => item.source_work === receipt.work_id);
          expect(warning?.approach).toBe(
            scenario === "private alternative" ? "avoid_repeat" : "compare_alternative"
          );
          if (scenario === "private alternative") {
            expect(result.past_cases).toHaveLength(1);
            expect(JSON.stringify(turn.messages)).not.toContain(alternativeId!);
            expect(warning).not.toHaveProperty("alternative_source");
          } else {
            expect(result.past_cases).toHaveLength(2);
            expect(warning?.alternative_source).toBe(alternativeId);
          }
        }
        expect(JSON.stringify(turn.messages).includes("Check currency first")).toBe(
          scenario === "case memory" ||
            scenario === "own personal" ||
            scenario === "indirect" ||
            scenario === "paired history"
        );
        if (scenario === "indirect")
          expect(JSON.parse(String(turn.messages[1]?.content))).toMatchObject({
            past_cases: [
              {
                hops: 2,
                mentor_example: true,
                approach: "adapt_and_verify",
                reports: { worked: 1, failed: 0, assessment: "positive" }
              }
            ]
          });
        expect(JSON.stringify(turn.messages)).not.toContain("Private report only 97531");
        expect(
          JSON.stringify(f.calls.filter((c) => c.task_type === "manager_work_plan"))
        ).not.toContain("Check currency first");
        return;
      }
      if (scenario === "complete") {
        expect(work.status).toBe("completed");
        expect(f.calls).toHaveLength(3);
        expect(f.calls.find((call) => call.task_type === "manager_work_draft")?.agent_id).toMatch(
          /^cosmora-org-/
        );
        expect(JSON.stringify(f.calls)).toContain("Cite evidence");
        expect(JSON.stringify(f.calls)).toContain("Keep release estimates evidence based");
        expect(f.dag.get(graph.id, owner)?.nodes[0]?.status).toBe("completed");
      } else {
        expect(work.status).toBe("failed");
        expect(work.error_code).toBe("ORGANIZATION_DISPATCH_REVOKED");
        expect(f.calls).toHaveLength(scenario === "revoke before claim" ? 0 : 1);
        expect(f.store.file(work.id, owner, "result.md")).toBeNull();
      }
    } finally {
      await app.close();
    }
  }
);

function agentMaterials(calls: ModelRequest[], index: number) {
  const turn = calls.filter((c) => c.task_type === "manager_work_draft")[index]!;
  const input = JSON.parse(String(turn.messages.find((m) => m.role === "user")!.content)) as {
    materials: { instructions: string };
  };
  return JSON.parse(input.materials.instructions) as unknown;
}

it.each([
  "deliver",
  "forged recipient",
  "critic rejects",
  "forged artifact",
  "corrupt artifact",
  "forged reply",
  "wait cancelled",
  "wait restart",
  "wait timeout"
] as const)(
  "publishes agent messages only with a reviewed and authorized outbox: %s",
  async (scenario) => {
    let requestSequence = 0;
    const f = await fixture({
      output: (request) => {
        const input = JSON.stringify(request.messages);
        if (
          input.includes("Create an independent file") &&
          request.task_type === "manager_work_draft"
        ) {
          return {
            files: [
              { name: "result.md", content: "Analysis complete." },
              {
                name: "organization_messages.json",
                content: JSON.stringify([
                  {
                    assignment_id: "a",
                    text: "Answer from B",
                    kind: "reply",
                    request_sequence:
                      scenario === "forged reply" ? requestSequence + 1 : requestSequence
                  }
                ])
              }
            ]
          };
        }
        if (!input.includes("Create an exact brief")) return undefined;
        if (request.task_type === "manager_work_draft") {
          return {
            files: [
              { name: "result.md", content: "Research complete." },
              {
                name: "organization_messages.json",
                content: JSON.stringify([
                  {
                    assignment_id: scenario === "forged recipient" ? "a" : "b",
                    text: "Research evidence from agent A",
                    kind: "request",
                    artifact_names: [scenario === "forged artifact" ? "unrelated.md" : "result.md"]
                  }
                ])
              }
            ]
          };
        }
        if (request.task_type === "manager_work_review" && scenario === "critic rejects")
          return { verdict: "FAIL", reason: "Message failed review" };
        return undefined;
      }
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const configuration: StarsOrganizationInput = {
      name: "Team",
      autonomy: "A2",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A2" }],
      participants: [
        { id: "p", name: "Researcher", kind: "agent", autonomy: "A2" },
        { id: "q", name: "Analyst", kind: "agent", autonomy: "A2" }
      ],
      assignments: [
        {
          id: "a",
          participant_id: "p",
          department_id: "d",
          manager_assignment_id: null,
          role: "executor",
          title: "Researcher",
          autonomy: "A2"
        },
        {
          id: "b",
          participant_id: "q",
          department_id: "d",
          manager_assignment_id: null,
          role: "executor",
          title: "Analyst",
          autonomy: "A2"
        }
      ]
    };
    const org = orgStore.createOrganization(owner, owner, "communication", configuration);
    const plan = orgStore.createOrganizationTaskPlan(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "communication-plan",
        expected_version: org.version,
        title: "Research exchange",
        nodes: nodes.map((node) => ({
          ...node,
          assignment_id: node.id === "independent" ? "b" : "a"
        }))
      },
      validateOrganizationTaskPlan
    );
    const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
    const app = Fastify();
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => ({
          owner_id: owner,
          actor_id: owner,
          actor_kind: "owner",
          assurance: "local",
          session_id: owner,
          authenticated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60_000).toISOString()
        })
      });
      const base = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
      const send = (id: string, assignment_id: string, text: string) =>
        app.inject({
          method: "POST",
          url: base + "/messages",
          payload: {
            client_request_id: id,
            expected_version: org.version,
            target: { kind: "direct", assignment_id },
            text
          }
        });
      const visible = await send("visible", "a", "Owner brief for A");
      const hidden = await send("hidden", "b", "Unselected private context for B");
      expect(visible.statusCode).toBe(200);
      expect(hidden.statusCode).toBe(200);
      expect((await send("agent-msg-forged", "b", "Impersonation")).statusCode).toBe(409);
      const dispatch = (node: string, version: number, recipients: string[], inbox: number[]) =>
        app.inject({
          method: "POST",
          url: base + "/task-plans/" + plan.id + "/dispatch",
          payload: {
            project_id: f.project.id,
            graph_id: graph.id,
            expected_graph_version: version,
            expected_plan_version: plan.version,
            expected_organization_version: org.version,
            node_id: node,
            acknowledge_cost: true,
            confirm: true,
            communication: { recipient_assignment_ids: recipients, inbox_sequences: inbox }
          }
        });
      const inboxA = visible.json<{ sequence: number }>().sequence;
      const inboxB = hidden.json<{ sequence: number }>().sequence;
      expect((await dispatch("brief", graph.version, ["b"], [inboxB])).statusCode).toBe(409);
      expect((await dispatch("brief", graph.version, ["a"], [inboxA])).statusCode).toBe(409);
      const accepted = await dispatch("brief", graph.version, ["b"], [inboxA]);
      expect(accepted.statusCode).toBe(200);
      expect((await dispatch("brief", graph.version, [], [inboxA])).statusCode).toBe(409);
      const source = accepted.json<{ work_id: string }>().work_id;
      expect(orgStore.organizationMessages(org.team_scope, owner).items).toHaveLength(2);
      await f.coordinator.execute(source, owner);
      const sent = orgStore.organizationMessages(org.team_scope, owner).items;
      if (["forged recipient", "critic rejects", "forged artifact"].includes(scenario)) {
        expect(f.store.get(source, owner)?.status).not.toBe("completed");
        expect(sent).toHaveLength(2);
        return;
      }
      expect(f.store.get(source, owner)?.status).toBe("completed");
      expect(JSON.stringify(f.calls)).toContain("Owner brief for A");
      expect(JSON.stringify(f.calls)).not.toContain("Unselected private context for B");
      expect(agentMaterials(f.calls, 0)).toMatchObject({
        communication: { inbox: [{ sequence: inboxA, author: { kind: "user", role: "owner" } }] }
      });
      expect(JSON.stringify(agentMaterials(f.calls, 0))).not.toContain(owner);
      const message = sent.find((m) => m.author.kind === "agent")!;
      expect(message.author).toEqual({
        kind: "agent",
        assignment_id: "a",
        participant_id: "p",
        work_id: source,
        graph_id: graph.id,
        node_id: "brief"
      });
      expect(message.recipients.map((r) => r.assignment_id)).toEqual(["b"]);
      expect(message.text).toBe("Research evidence from agent A");
      expect(message.execution_enabled).toBe(false);
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      expect(message.conversation).toEqual({ kind: "request" });
      expect(message.artifacts).toHaveLength(1);
      const ref = message.artifacts![0]!;
      expect(ref.name).toBe("result.md");
      expect(ref.work_id).toBe(source);
      expect(ref.sha256).toBe(createHash("sha256").update("Research complete.").digest("hex"));
      const next = f.dag.get(graph.id, owner)!;
      requestSequence = message.sequence;
      if (scenario === "corrupt artifact") {
        f.db.sqlite
          .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
          .run("Corrupted bytes", ref.artifact_id);
        expect(
          (await dispatch("independent", next.version, ["a"], [message.sequence])).statusCode
        ).toBe(409);
        expect(f.calls).toHaveLength(3);
        return;
      }
      const waitPayload = {
        project_id: f.project.id,
        graph_id: graph.id,
        expected_graph_version: next.version,
        expected_plan_version: plan.version,
        expected_organization_version: org.version,
        node_id: "document",
        request_sequence: message.sequence,
        wait_minutes: 5,
        acknowledge_cost: true,
        confirm: true
      };
      const waitUrl = base + "/task-plans/" + plan.id + "/wait";
      expect(
        (
          await app.inject({
            method: "POST",
            url: waitUrl,
            payload: { ...waitPayload, node_id: "independent" }
          })
        ).statusCode
      ).toBe(409);
      const armed = await app.inject({ method: "POST", url: waitUrl, payload: waitPayload });
      expect(armed.statusCode).toBe(200);
      expect(armed.json<{ wait: { status: string } }>().wait.status).toBe("waiting");
      f.dag.advance();
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      expect(f.calls).toHaveLength(3);
      let waitingGraph = f.dag.get(graph.id, owner)!;
      if (scenario === "wait cancelled") {
        const cancelled = await app.inject({
          method: "POST",
          url: base + "/task-plans/" + plan.id + "/cancel-wait",
          payload: {
            graph_id: graph.id,
            expected_graph_version: waitingGraph.version,
            node_id: "document"
          }
        });
        expect(cancelled.statusCode).toBe(200);
        expect(cancelled.json<{ wait: { status: string } }>().wait.status).toBe("cancelled");
      } else if (scenario === "wait restart") {
        f.dag.recoverAutomation();
        expect(
          f.dag.get(graph.id, owner)?.nodes.find((n) => n.id === "document")?.organization_wait
            ?.status
        ).toBe("paused");
      } else if (scenario === "wait timeout") {
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
        try {
          f.dag.advance();
        } finally {
          clock.mockRestore();
        }
        expect(
          f.dag.get(graph.id, owner)?.nodes.find((n) => n.id === "document")?.organization_wait
            ?.reason
        ).toBe("REPLY_TIMEOUT");
      }
      waitingGraph = f.dag.get(graph.id, owner)!;
      const received = await dispatch(
        "independent",
        waitingGraph.version,
        ["a"],
        [message.sequence]
      );
      expect(received.statusCode).toBe(200);
      const receiver = received.json<{ work_id: string }>().work_id;
      await f.coordinator.execute(receiver, owner);
      expect(JSON.stringify(f.calls.slice(3))).toContain("Research evidence from agent A");
      expect(JSON.stringify(f.calls.slice(3))).toContain("Research complete.");
      expect(agentMaterials(f.calls, 1)).toMatchObject({
        communication: {
          inbox: [
            {
              sequence: message.sequence,
              author: {
                kind: "agent",
                role: "executor",
                name: "Researcher",
                assignment_id: "a",
                relation: "peer"
              }
            }
          ]
        }
      });
      expect(JSON.stringify(f.calls.slice(3))).not.toContain("Owner brief for A");
      const history = orgStore.organizationMessages(org.team_scope, owner).items;
      if (scenario === "forged reply") {
        expect(f.store.get(receiver, owner)?.status).toBe("failed");
        expect(history).toHaveLength(3);
      } else {
        expect(f.store.get(receiver, owner)?.status).toBe("completed");
        expect(history).toHaveLength(4);
        const reply = history.find((m) => m.conversation?.kind === "reply")!;
        expect(reply.conversation).toEqual({ kind: "reply", request_sequence: message.sequence });
        expect(reply.text).toBe("Answer from B");
        expect(reply.recipients.map((r) => r.assignment_id)).toEqual(["a"]);
        const before = f.dag.get(graph.id, owner)!;
        expect(f.store.list(f.project.id, owner)).toHaveLength(2);
        expect(before.nodes.find((n) => n.id === "document")?.attempts).toHaveLength(0);
        f.dag.advance();
        f.dag.advance();
        const after = f.dag.get(graph.id, owner)!;
        const continuation = after.nodes.find((n) => n.id === "document")!;
        if (scenario === "deliver") {
          expect(continuation.organization_wait?.status).toBe("dispatched");
          expect(continuation.organization_wait?.reply_sequence).toBe(reply.sequence);
          expect(continuation.attempts).toHaveLength(1);
          expect(f.store.list(f.project.id, owner)).toHaveLength(3);
          expect(f.calls).toHaveLength(6);
          await f.coordinator.execute(continuation.attempts[0]!.work_id, owner);
          expect(f.store.get(continuation.attempts[0]!.work_id, owner)?.status).toBe("completed");
          expect(JSON.stringify(f.calls.slice(6))).toContain("Answer from B");
          expect(agentMaterials(f.calls, 2)).toMatchObject({
            communication: {
              original_request: { author: { kind: "agent", relation: "self", assignment_id: "a" } },
              inbox: [
                { author: { kind: "agent", relation: "peer", assignment_id: "b", name: "Analyst" } }
              ]
            }
          });
          expect(JSON.stringify(f.calls.slice(6))).not.toContain("Owner brief for A");
        } else {
          expect(continuation.attempts).toHaveLength(0);
          expect(f.store.list(f.project.id, owner)).toHaveLength(2);
        }
      }
    } finally {
      await app.close();
    }
  }
);

it.each([
  "apply",
  "forged target",
  "critic rejects",
  "stale roster",
  "auto-apply",
  "auto-low-manager",
  "auto-low-policy",
  "auto-cancel",
  "auto-restart",
  "auto-timeout",
  "auto-policy-revoke",
  "auto-stale-roster",
  "auto-worker-failed",
  "auto-policy-after-queue"
] as const)("applies only an owner-confirmed reviewed manager selection: %s", async (scenario) => {
  const f = await fixture({
    output: (request) => {
      const input = JSON.stringify(request.messages);
      if (!input.includes("Coordinate the department")) {
        if (
          scenario === "auto-worker-failed" &&
          request.task_type === "manager_work_review" &&
          input.includes("Create an exact brief")
        )
          return { verdict: "FAIL", reason: "Worker review failed" };
        return undefined;
      }
      if (request.task_type === "manager_work_draft") {
        return {
          files: [
            {
              name: "organization_delegation.json",
              content: JSON.stringify({
                node_ids: scenario === "forged target" ? ["outside"] : ["brief", "independent"],
                rationale: "Complete the two approved research tasks."
              })
            }
          ]
        };
      }
      if (request.task_type === "manager_work_review" && scenario === "critic rejects")
        return { verdict: "FAIL", reason: "Rejected delegation" };
      return undefined;
    }
  });
  const automatic = scenario.startsWith("auto-");
  if (automatic && scenario !== "auto-low-policy")
    f.policy.updateProfile({
      projectId: f.project.id,
      baseLevel: "A4",
      overrides: [],
      expectedVersion: f.policy.getProfile(f.project.id)!.version
    });
  const level = automatic && scenario !== "auto-low-manager" ? ("A4" as const) : ("A3" as const);
  const orgStore = new StarsOrgStore(f.db.sqlite);
  const configuration: StarsOrganizationInput = {
    name: "Department",
    autonomy: level,
    departments: [{ id: "d", name: "Research", parent_id: null, autonomy: level }],
    participants: [
      { id: "m", name: "Manager", kind: "agent", autonomy: level },
      { id: "p", name: "Worker", kind: "agent", autonomy: "A2" },
      { id: "q", name: "Outside", kind: "agent", autonomy: "A2" }
    ],
    assignments: [
      {
        id: "manager",
        participant_id: "m",
        department_id: "d",
        manager_assignment_id: null,
        role: "manager",
        title: "Manager",
        autonomy: level
      },
      {
        id: "worker",
        participant_id: "p",
        department_id: "d",
        manager_assignment_id: "manager",
        role: "executor",
        title: "Worker",
        autonomy: "A2"
      },
      {
        id: "outside",
        participant_id: "q",
        department_id: "d",
        manager_assignment_id: null,
        role: "executor",
        title: "Outside",
        autonomy: "A2"
      }
    ]
  };
  const org = orgStore.createOrganization(owner, owner, "manager-runtime", configuration);
  const plan = orgStore.createOrganizationTaskPlan(
    org.team_scope,
    owner,
    owner,
    {
      client_request_id: "manager-plan",
      expected_version: org.version,
      title: "Coordination",
      nodes: [
        {
          id: "manager",
          title: "Coordinate",
          goal: "Coordinate the department",
          depends_on: [],
          assignment_id: "manager"
        },
        ...nodes.map((node) => ({ ...node, assignment_id: "worker" })),
        {
          id: "outside",
          title: "Outside",
          goal: "Unrelated task",
          depends_on: [],
          assignment_id: "outside"
        }
      ]
    },
    validateOrganizationTaskPlan
  );
  const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
  const app = Fastify();
  let identity: IdentityContext = {
    owner_id: owner,
    actor_id: owner,
    actor_kind: "owner",
    assurance: "local",
    session_id: owner,
    authenticated_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString()
  };
  try {
    registerStarsMissionRoutes({
      app,
      store: new StarsMissionStore(f.db.sqlite),
      orgStore,
      dag: f.dag,
      identityFor: () => identity
    });
    const base =
      "/api/v1/stars/organizations/" +
      encodeURIComponent(org.team_scope) +
      "/task-plans/" +
      plan.id;
    const common = {
      project_id: f.project.id,
      graph_id: graph.id,
      expected_graph_version: graph.version,
      expected_plan_version: plan.version,
      expected_organization_version: org.version,
      acknowledge_cost: true,
      confirm: true
    };
    const dispatch = (node: string, ids: string[]) =>
      app.inject({
        method: "POST",
        url: base + "/dispatch",
        payload: { ...common, node_id: node, management: { target_node_ids: ids } }
      });
    expect((await dispatch("manager", ["outside"])).statusCode).toBe(409);
    expect((await dispatch("manager", ["document"])).statusCode).toBe(409);
    expect((await dispatch("brief", ["independent"])).statusCode).toBe(409);
    const accepted = await dispatch("manager", ["brief", "independent"]);
    expect(accepted.statusCode).toBe(200);
    const source = accepted.json<{ work_id: string }>().work_id;
    if (automatic) {
      const admitted = f.dag.get(graph.id, owner)!;
      const grantPayload = {
        ...common,
        expected_graph_version: admitted.version,
        manager_work_id: source,
        wait_minutes: 5
      };
      const arm = (body: typeof grantPayload = grantPayload) =>
        app.inject({
          method: "POST",
          url: base + "/arm-coordination",
          payload: body
        });
      expect((await arm({ ...grantPayload, acknowledge_cost: false })).statusCode).toBe(400);
      identity = { ...identity, actor_id: "worker" };
      expect((await arm()).statusCode).toBe(403);
      identity = { ...identity, actor_id: owner };
      const armed = await arm();
      if (scenario === "auto-low-manager" || scenario === "auto-low-policy") {
        expect(armed.statusCode).toBe(409);
        f.dag.advance();
        expect(f.store.list(f.project.id, owner)).toHaveLength(1);
        expect(f.calls).toHaveLength(0);
        return;
      }
      expect(armed.statusCode).toBe(200);
      expect(armed.json<{ coordination: { status: string } }>().coordination.status).toBe("armed");
      f.dag.advance();
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      expect(f.calls).toHaveLength(0);
      if (scenario === "auto-cancel") {
        const cancelled = await app.inject({
          method: "POST",
          url: base + "/cancel-coordination",
          payload: {
            graph_id: graph.id,
            expected_graph_version: f.dag.get(graph.id, owner)!.version
          }
        });
        expect(cancelled.statusCode).toBe(200);
      } else if (scenario === "auto-restart") {
        f.dag.recoverAutomation();
      } else if (scenario === "auto-timeout") {
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
        try {
          f.dag.advance();
        } finally {
          clock.mockRestore();
        }
      }
      await f.coordinator.execute(source, owner);
      expect(f.store.get(source, owner)?.status).toBe("completed");
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      if (scenario === "auto-policy-revoke") {
        f.policy.updateProfile({
          projectId: f.project.id,
          baseLevel: "A2",
          overrides: [],
          expectedVersion: f.policy.getProfile(f.project.id)!.version
        });
      } else if (scenario === "auto-stale-roster") {
        orgStore.replaceOrganization(org.team_scope, owner, owner, org.version, {
          ...configuration,
          participants: configuration.participants.map((p) =>
            p.id === "m" ? { ...p, status: "paused" } : p
          )
        });
      }
      f.dag.advance();
      f.dag.advance();
      const latest = f.dag.get(graph.id, owner)!;
      const state = latest.organization_coordination!;
      if (
        scenario !== "auto-apply" &&
        scenario !== "auto-worker-failed" &&
        scenario !== "auto-policy-after-queue"
      ) {
        expect(["paused", "cancelled", "attention"]).toContain(state.status);
        expect(state.work_ids).toBeUndefined();
        expect(f.store.list(f.project.id, owner)).toHaveLength(1);
        expect(f.calls).toHaveLength(3);
        return;
      }
      expect(state.status).toBe("monitoring");
      expect(state.work_ids).toHaveLength(2);
      expect(f.store.list(f.project.id, owner)).toHaveLength(3);
      expect(f.calls).toHaveLength(3);
      if (scenario === "auto-policy-after-queue") {
        f.policy.updateProfile({
          projectId: f.project.id,
          baseLevel: "A2",
          overrides: [],
          expectedVersion: f.policy.getProfile(f.project.id)!.version
        });
      }
      for (const id of state.work_ids!) {
        expect(f.store.get(id, owner)?.dag_binding?.organization_delegated_by?.work_id).toBe(
          source
        );
        await f.coordinator.execute(id, owner);
      }
      f.dag.advance();
      const terminal = f.dag.get(graph.id, owner)!.organization_coordination!;
      expect(terminal.status).toBe(scenario === "auto-apply" ? "completed" : "attention");
      if (scenario === "auto-policy-after-queue") expect(f.calls).toHaveLength(3);
      expect(f.store.list(f.project.id, owner)).toHaveLength(3);
      return;
    }
    await f.coordinator.execute(source, owner);
    expect(f.store.list(f.project.id, owner)).toHaveLength(1);
    const meta = f.store.runtime
      .artifacts(f.project.id, owner, source)
      .find((a) => a.name === "organization_delegation.json" && a.published);
    if (scenario === "forged target" || scenario === "critic rejects") {
      expect(meta).toBeUndefined();
      expect(f.store.get(source, owner)?.status).toBe("failed");
      return;
    }
    expect(meta).toBeDefined();
    expect(f.store.get(source, owner)?.status).toBe("completed");
    const latest = f.dag.get(graph.id, owner)!;
    const payload = {
      ...common,
      expected_graph_version: latest.version,
      manager_work_id: source,
      artifact_sha256: meta!.sha256
    };
    const apply = (body: typeof payload = payload) =>
      app.inject({
        method: "POST",
        url: base + "/apply-delegation",
        payload: body
      });
    expect((await apply({ ...payload, artifact_sha256: "0".repeat(64) })).statusCode).toBe(409);
    identity = { ...identity, actor_id: "worker" };
    expect((await apply()).statusCode).toBe(403);
    identity = { ...identity, actor_id: owner };
    if (scenario === "stale roster") {
      orgStore.replaceOrganization(org.team_scope, owner, owner, org.version, {
        ...configuration,
        participants: configuration.participants.map((p) =>
          p.id === "m" ? { ...p, status: "paused" } : p
        )
      });
      expect((await apply()).statusCode).toBe(409);
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      return;
    }
    const result = await apply();
    expect(result.statusCode).toBe(200);
    const receipt = result.json<{ graph_id: string; work_ids: string[] }>();
    expect(receipt.work_ids).toHaveLength(2);
    const history = (scope = org.team_scope, exclude = "other", position = "worker") =>
      f.store.organizationRoutingRecords(
        f.project.id,
        owner,
        scope,
        org.version,
        exclude,
        new Set([position])
      );
    expect(history().map((r) => r.accepted)).toEqual([false, false]);
    expect(history("other")).toEqual([]);
    expect(history(org.team_scope, graph.id)).toEqual([]);
    expect(history(org.team_scope, "other", "outside")).toEqual([]);
    expect((await apply()).json()).toEqual(receipt);
    expect(f.calls).toHaveLength(3);
    expect(f.store.list(f.project.id, owner)).toHaveLength(3);
    for (const id of receipt.work_ids) {
      const child = f.store.get(id, owner)!;
      expect(child.status).toBe("queued");
      expect(child.dag_binding?.organization_delegated_by).toEqual({
        work_id: source,
        artifact_sha256: meta!.sha256
      });
      await f.coordinator.execute(id, owner);
      expect(f.store.get(id, owner)?.status).toBe("completed");
    }
    expect(history().map((r) => r.accepted)).toEqual([true, true]);
    f.dag.advance();
    expect(history().map((r) => r.accepted)).toEqual([true, true]);
    expect(
      f.dag.get(graph.id, owner)?.nodes.find((n) => n.id === "outside")?.attempts
    ).toHaveLength(0);
  } finally {
    await app.close();
  }
});

it.each([
  "replace",
  "failed replacement",
  "roster revoked",
  "reject live task",
  "shared experience",
  "experience declined",
  "experience link removed",
  "selected attachment",
  "corrupt selected attachment",
  "parallel corrupt selected attachment"
] as const)(
  "reassigns only a failed independent task to a permitted fallback: %s",
  async (scenario) => {
    const testExperience = scenario.startsWith("experience") || scenario === "shared experience";
    const includeExperience = testExperience && scenario !== "experience declined";
    const mentorLesson = "Verify currency before totaling";
    const learnedResult = "Adapted currency verification";
    const parallelRestore = scenario === "parallel corrupt selected attachment";
    const testAttachment = scenario.includes("selected attachment");
    const attachmentContent = "Verified supplier exports 81279.";
    let sequence: number | undefined;
    let attachmentId: string | undefined;
    let reviews = 0;
    const f = await fixture({
      output: (request) => {
        if (
          request.task_type === "manager_work_draft" &&
          String(request.messages[1]?.content).includes("Attachment seed")
        ) {
          return {
            files: [
              { name: "totals.md", content: attachmentContent },
              { name: "unselected.md", content: "Unselected private ledger 38126" },
              {
                name: "organization_messages.json",
                content: JSON.stringify([
                  {
                    assignment_id: "b",
                    text: "Use reconciled exports",
                    artifact_names: ["totals.md"]
                  }
                ])
              }
            ]
          };
        }
        if (request.task_type === "manager_work_draft" && testExperience) {
          const input = String(request.messages[1]?.content);
          for (const [marker, lesson] of [
            ["Mentor seed", mentorLesson],
            ["Personal seed", "Private rounding workflow"],
            ["Other team seed", "Foreign currency workflow"]
          ]) {
            if (input.includes(marker!))
              return {
                files: [
                  { name: "result.md", content: "Restricted source file 82461" },
                  {
                    name: "stars-case.json",
                    content: JSON.stringify({
                      situation: "Verify supplier currency",
                      action: "Audit supplier currency",
                      outcome: "Totals reconciled",
                      lesson,
                      result: "worked"
                    })
                  }
                ]
              };
          }
          if (input.includes(mentorLesson))
            return { files: [{ name: "result.md", content: learnedResult }] };
        }
        if (
          request.task_type === "manager_work_review" &&
          !String(request.messages[1]?.content).includes(" seed") &&
          (++reviews === 1 || scenario === "failed replacement")
        )
          return { verdict: "FAIL", reason: "Result does not satisfy the task" };
        return undefined;
      }
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const configuration: StarsOrganizationInput = {
      name: "Recovery team",
      autonomy: "A3",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A3" }],
      participants: [
        { id: "m", name: "Supervisor", kind: "agent", autonomy: "A3" },
        { id: "a", name: "Primary", kind: "agent", autonomy: "A2" },
        { id: "b", name: "Fallback", kind: "agent", autonomy: "A2" },
        { id: "c", name: "Outside", kind: "agent", autonomy: "A2" },
        { id: "h", name: "Human", kind: "human", autonomy: "A2" },
        { id: "z", name: "Higher", kind: "agent", autonomy: "A3" }
      ],
      assignments: [
        {
          id: "m",
          participant_id: "m",
          department_id: "d",
          manager_assignment_id: null,
          role: "manager",
          title: "Supervisor",
          autonomy: "A3"
        },
        ...(["a", "b", "c", "h", "z"] as const).map((id) => ({
          id,
          participant_id: id,
          department_id: "d",
          manager_assignment_id: id === "c" ? null : "m",
          role: "executor" as const,
          title: id === "b" ? "Replacement investigator" : "Investigator",
          autonomy: id === "z" ? ("A3" as const) : ("A2" as const)
        }))
      ]
    };
    const org = orgStore.createOrganization(owner, owner, "recovery", configuration);
    if (testAttachment) {
      const sourcePlan = orgStore.createOrganizationTaskPlan(
        org.team_scope,
        owner,
        owner,
        {
          client_request_id: "attachment-source",
          expected_version: org.version,
          title: "Source",
          nodes: [
            {
              id: "seed",
              title: "Attachment seed",
              goal: "Attachment seed for a new report",
              depends_on: [],
              assignment_id: "c"
            }
          ]
        },
        validateOrganizationTaskPlan
      );
      const sourceGraph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, sourcePlan, org);
      const source = f.dag.dispatchOrganizationNode(
        f.project.id,
        owner,
        owner,
        sourceGraph.id,
        sourceGraph.version,
        "seed",
        sourcePlan,
        org,
        { inbox_sequences: [], recipient_assignment_ids: ["b"] }
      );
      await f.coordinator.execute(source.id, owner);
      expect(f.store.get(source.id, owner)?.status).toBe("completed");
      const message = orgStore.organizationMessages(org.team_scope, owner).items[0]!;
      sequence = message.sequence;
      attachmentId = message.artifacts![0]!.artifact_id;
      f.calls.length = 0;
    }
    if (testExperience) {
      orgStore.saveOrganizationCanvas(org.team_scope, owner, {
        expected_organization_version: org.version,
        expected_version: 0,
        canvas: {
          nodes: [],
          viewport: { zoom: 1, x: 0, y: 0 },
          edges: [{ id: "peer", from: "b", to: "c", kind: "collaboration", label: "" }]
        }
      });
      const other = orgStore.createOrganization(owner, owner, "unrelated", configuration);
      for (const [team, marker, experience] of [
        [org, "Mentor seed", "network"],
        [org, "Personal seed", "personal"],
        [other, "Other team seed", "network"]
      ] as const) {
        const plan = orgStore.createOrganizationTaskPlan(
          team.team_scope,
          owner,
          owner,
          {
            client_request_id: marker.replaceAll(" ", "-"),
            expected_version: team.version,
            title: marker,
            nodes: [
              {
                id: "seed",
                title: marker,
                goal: marker + " for supplier currency",
                depends_on: [],
                assignment_id: "c"
              }
            ]
          },
          validateOrganizationTaskPlan
        );
        const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, team);
        const work = f.dag.dispatchOrganizationNode(
          f.project.id,
          owner,
          owner,
          graph.id,
          graph.version,
          "seed",
          plan,
          team,
          { experience, inbox_sequences: [], recipient_assignment_ids: [] }
        );
        await f.coordinator.execute(work.id, owner);
        expect(f.store.get(work.id, owner)?.status).toBe("completed");
      }
      f.calls.length = 0;
    }
    const plan = orgStore.createOrganizationTaskPlan(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "recovery-plan",
        expected_version: org.version,
        title: "Recovery",
        nodes: [
          {
            id: "brief",
            title: "Brief",
            goal: testExperience
              ? "Verify supplier currency for a new report"
              : "Create a verified report",
            depends_on: [],
            assignment_id: "a"
          }
        ]
      },
      validateOrganizationTaskPlan
    );
    const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
    const app = Fastify();
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => ({
          owner_id: owner,
          actor_id: owner,
          actor_kind: "owner",
          assurance: "local",
          session_id: owner,
          authenticated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60_000).toISOString()
        })
      });
      const base =
        "/api/v1/stars/organizations/" +
        encodeURIComponent(org.team_scope) +
        "/task-plans/" +
        plan.id;
      const common = {
        project_id: f.project.id,
        graph_id: graph.id,
        expected_graph_version: graph.version,
        expected_plan_version: plan.version,
        expected_organization_version: org.version,
        node_id: "brief",
        confirm: true,
        acknowledge_cost: true
      };
      let first: string;
      if (parallelRestore) {
        f.policy.updateProfile({
          projectId: f.project.id,
          baseLevel: "A4",
          overrides: [],
          expectedVersion: f.policy.getProfile(f.project.id)!.version
        });
        f.dag.armOrganizationParallel(
          f.project.id,
          owner,
          graph.id,
          graph.version,
          ["brief"],
          1,
          5,
          plan,
          org
        );
        f.dag.advance();
        first = f.dag.get(graph.id, owner)!.nodes[0]!.attempts[0]!.work_id;
      } else {
        const dispatched = await app.inject({
          method: "POST",
          url: base + "/dispatch",
          payload: common
        });
        expect(dispatched.statusCode).toBe(200);
        first = dispatched.json<{ work_id: string }>().work_id;
      }
      const replace = (payload: Record<string, unknown>) =>
        app.inject({ method: "POST", url: base + "/reassign", payload });
      const request = () => ({
        ...common,
        expected_graph_version: f.dag.get(graph.id, owner)!.version,
        previous_work_id: first,
        replacement_assignment_id: "b",
        reason: "Independent second review",
        ...(includeExperience ? { include_team_experience: true } : {}),
        ...(sequence ? { inbox_sequences: [sequence] } : {})
      });
      expect((await replace(request())).statusCode).toBe(409);
      if (scenario === "reject live task") {
        expect(f.calls).toHaveLength(0);
        return;
      }
      await f.coordinator.execute(first, owner);
      if (parallelRestore) f.dag.advance();
      expect(f.store.get(first, owner)?.status).toBe("failed");
      const failed = f.dag.get(graph.id, owner)!;
      expect(failed.nodes[0]?.status).toBe("failed");
      const snapshot = failed.nodes[0]!.attempts[0]!;
      const payload = request();
      const qs = new URLSearchParams({
        graph_id: graph.id,
        node_id: "brief",
        expected_plan_version: String(plan.version),
        expected_organization_version: String(org.version)
      });
      const candidates = await app.inject({
        method: "GET",
        url: base + "/reassignment-candidates?" + qs.toString()
      });
      expect(candidates.statusCode).toBe(200);
      expect(
        candidates
          .json<{ candidates: Array<{ assignment_id: string }> }>()
          .candidates.map((c) => c.assignment_id)
      ).toEqual(["b"]);
      for (const id of ["a", "c", "h", "z"]) {
        expect((await replace({ ...payload, replacement_assignment_id: id })).statusCode).toBe(409);
      }
      expect((await replace({ ...payload, acknowledge_cost: false })).statusCode).toBe(400);
      expect(
        (await replace({ ...payload, expected_graph_version: graph.version })).statusCode
      ).toBe(409);
      if (scenario === "roster revoked") {
        orgStore.replaceOrganization(org.team_scope, owner, owner, org.version, {
          ...configuration,
          participants: configuration.participants.map((p) =>
            p.id === "b" ? { ...p, status: "paused" } : p
          )
        });
        expect((await replace(payload)).statusCode).toBe(409);
        expect(f.store.list(f.project.id, owner)).toHaveLength(1);
        return;
      }
      expect((await replace({ ...payload, include_team_experience: "personal" })).statusCode).toBe(
        400
      );
      if (sequence) {
        expect((await replace({ ...payload, inbox_sequences: [sequence + 1] })).statusCode).toBe(
          409
        );
        const other = orgStore.createOrganization(
          owner,
          owner,
          "unrelated-attachment",
          configuration
        );
        const foreign = orgStore.recordOrganizationMessage(
          other.team_scope,
          owner,
          owner,
          {
            client_request_id: "other-attachment",
            expected_version: other.version,
            target: { kind: "direct", assignment_id: "b" },
            text: "Foreign team note"
          },
          () => [
            {
              assignment_id: "b",
              participant_id: "b",
              department_id: "d",
              name: "Fallback",
              title: "Investigator"
            }
          ]
        );
        const wrongRecipient = orgStore.recordOrganizationMessage(
          org.team_scope,
          owner,
          owner,
          {
            client_request_id: "wrong-recipient",
            expected_version: org.version,
            target: { kind: "direct", assignment_id: "a" },
            text: "Original executor only"
          },
          () => [
            {
              assignment_id: "a",
              participant_id: "a",
              department_id: "d",
              name: "Primary",
              title: "Investigator"
            }
          ]
        );
        for (const message of [foreign, wrongRecipient]) {
          expect(
            (await replace({ ...payload, inbox_sequences: [message.sequence] })).statusCode
          ).toBe(409);
        }
      }
      const accepted = await replace(payload);
      expect(accepted.statusCode).toBe(200);
      const receipt = accepted.json<{ work_id: string; status: string }>();
      expect(receipt.status).toBe("queued");
      expect((await replace(payload)).json()).toEqual(accepted.json());
      const withoutConsent = { ...payload, include_team_experience: undefined };
      expect(
        (
          await replace(
            includeExperience ? withoutConsent : { ...payload, include_team_experience: true }
          )
        ).statusCode
      ).toBe(409);
      expect((await replace({ ...payload, reason: "different" })).statusCode).toBe(409);
      expect(f.store.organizationWorkAllowed(f.store.get(first, owner)!)).toBe(false);
      const queued = f.store.get(receipt.work_id, owner)!;
      expect(queued.dag_binding?.organization_reassignment?.assignment_id).toBe("b");
      expect(JSON.stringify(queued.materials)).toContain("Replacement investigator");
      expect(queued.dag_binding?.organization_communication?.inbox_sequences).toEqual(
        sequence ? [sequence] : []
      );
      expect(f.dag.get(graph.id, owner)?.nodes[0]?.attempts[0]).toEqual(snapshot);
      if (scenario === "experience link removed") {
        orgStore.saveOrganizationCanvas(org.team_scope, owner, {
          expected_organization_version: org.version,
          expected_version: 1,
          canvas: { nodes: [], viewport: { zoom: 1, x: 0, y: 0 }, edges: [] }
        });
      }
      if (scenario === "corrupt selected attachment" || parallelRestore) {
        const resumePlan = () =>
          f.dag.resumeOrganizationParallel(
            f.project.id,
            owner,
            graph.id,
            f.dag.get(graph.id, owner)!.version,
            plan,
            org
          );
        if (parallelRestore) resumePlan();
        if (!attachmentId) throw Error("Missing fixture attachment");
        f.db.sqlite
          .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
          .run("Corrupted bytes", attachmentId);
        await f.coordinator.execute(receipt.work_id, owner);
        expect(f.store.get(receipt.work_id, owner)).toMatchObject({
          status: "blocked",
          error_code: "ORGANIZATION_REPLACEMENT_MATERIALS_UNAVAILABLE"
        });
        expect(f.dag.get(graph.id, owner)?.nodes[0]?.blocked_reason).toBe(
          "ORGANIZATION_REPLACEMENT_MATERIALS_UNAVAILABLE"
        );
        expect(f.calls).toHaveLength(3);
        if (parallelRestore) {
          f.dag.advance();
          const blocked = f.dag.get(graph.id, owner)!;
          expect(blocked.organization_parallel?.status).toBe("running");
          f.dag.pauseOrganizationParallel(graph.id, owner, blocked.version);
          resumePlan();
          expect(f.store.pending()).toHaveLength(0);
        }
        const held = f.dag.get(graph.id, owner)!;
        const resume = (extra: Record<string, unknown> = {}) =>
          app.inject({
            method: "POST",
            url: base + "/resume-replacement",
            payload: {
              ...common,
              expected_graph_version: held.version,
              work_id: receipt.work_id,
              ...extra
            }
          });
        expect((await resume({ confirm: false })).statusCode).toBe(400);
        expect((await resume({ work_id: first })).statusCode).toBe(409);
        expect((await resume()).json()).toEqual({ error: "ORGANIZATION_ARTIFACT_UNAVAILABLE" });
        expect(f.calls).toHaveLength(3);
        expect(f.store.pending()).toHaveLength(0);
        f.db.sqlite
          .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
          .run(attachmentContent, attachmentId);
        const resumed = await resume();
        expect(resumed.statusCode, resumed.body).toBe(200);
        expect(resumed.json()).toMatchObject({ work_id: receipt.work_id, status: "queued" });
        expect((await resume()).statusCode).toBe(409);
        expect(f.calls).toHaveLength(3);
      }
      await f.coordinator.execute(receipt.work_id, owner);
      if (parallelRestore) {
        f.dag.advance();
        expect(f.dag.get(graph.id, owner)?.organization_parallel?.status).toBe("completed");
      }
      const current = f.dag.get(graph.id, owner)!;
      expect(current.nodes[0]?.attempts).toHaveLength(2);
      expect(current.nodes[0]?.status).toBe(
        scenario === "failed replacement" ? "failed" : "completed"
      );
      expect(f.store.get(first, owner)?.status).toBe("failed");
      const drafts = f.calls.filter((call) => call.task_type === "manager_work_draft");
      expect(drafts).toHaveLength(2);
      if (testAttachment) {
        expect(agentMaterials(f.calls, 1)).toMatchObject({
          communication: {
            inbox: [{ sequence, author: { kind: "agent", assignment_id: "c", relation: "peer" } }],
            verified_artifacts: [
              { artifact_id: attachmentId, name: "totals.md", content: attachmentContent }
            ],
            permitted_recipients: []
          }
        });
        expect(JSON.stringify(drafts)).not.toContain("Unselected private ledger");
      }
      if (testExperience) {
        expect(JSON.stringify(drafts[0])).not.toContain(mentorLesson);
        const input = String(drafts[1]?.messages[1]?.content);
        expect(input.includes(mentorLesson)).toBe(scenario === "shared experience");
        expect(input).not.toMatch(
          /Private rounding workflow|Foreign currency workflow|Restricted source file/
        );
        expect(f.store.file(receipt.work_id, owner, "result.md") === learnedResult).toBe(
          scenario === "shared experience"
        );
        expect(f.store.file(receipt.work_id, owner, "stars-case.json")).toBeNull();
      }
      expect(drafts[0]?.agent_id).not.toBe(drafts[1]?.agent_id);
      expect((await replace({ ...payload, previous_work_id: receipt.work_id })).statusCode).toBe(
        409
      );
      expect(f.store.list(f.project.id, owner)).toHaveLength(
        testExperience ? 5 : testAttachment ? 3 : 2
      );
    } finally {
      await app.close();
    }
  }
);

const parallelScenarios = [
  "complete",
  "corrupt evidence",
  "stop",
  "restart",
  "revoke policy",
  "partial restart",
  "stop after restart",
  "restart changed policy",
  "interrupted attempt",
  "simultaneous",
  "two organizations",
  "pause during execution",
  "suspended agent",
  "parallel replacement",
  "queued handoff",
  "restart with replacement",
  "replacement rejected"
] as const;
it.each(parallelScenarios)(
  "runs bounded organization dependency waves with durable assignments: %s",
  async (scenario) => {
    const directory = mkdtempSync(join(tmpdir(), "stars-parallel-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "parallel.db");
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let entered = 0;
    let unlock!: () => void;
    const together = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const repair = [
      "parallel replacement",
      "queued handoff",
      "restart with replacement",
      "replacement rejected"
    ].includes(scenario);
    const queuedHandoff = scenario === "queued handoff";
    let reviews = 0;
    const f = await fixture({
      path,
      maxConcurrentWork: 2,
      output: (request) => {
        if (
          repair &&
          !queuedHandoff &&
          request.task_type === "manager_work_review" &&
          (++reviews === 2 || (reviews === 3 && scenario === "replacement rejected"))
        )
          return { verdict: "FAIL", reason: "Check missing evidence" };
        return undefined;
      },
      onCall: async (request) => {
        if (scenario === "pause during execution" && request.task_type === "manager_work_plan") {
          started();
          await together;
        }
        if (
          ["simultaneous", "two organizations"].includes(scenario) &&
          request.task_type === "manager_work_plan" &&
          ++entered <= 2
        ) {
          if (entered === 2) unlock();
          await together;
        }
      }
    });
    f.policy.updateProfile({
      projectId: f.project.id,
      baseLevel: "A4",
      overrides: [],
      expectedVersion: f.policy.getProfile(f.project.id)!.version
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const configuration: StarsOrganizationInput = {
      name: "Parallel team",
      autonomy: "A4",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A4" }],
      participants: [
        { id: "a", name: "Researcher", kind: "agent", autonomy: "A2" },
        { id: "b", name: "Analyst", kind: "agent", autonomy: "A2" }
      ],
      assignments: [
        {
          id: "a",
          participant_id: "a",
          department_id: "d",
          manager_assignment_id: null,
          role: "executor",
          title: "Researcher",
          autonomy: "A2"
        },
        {
          id: "b",
          participant_id: "b",
          department_id: "d",
          manager_assignment_id: null,
          role: "executor",
          title: "Analyst",
          autonomy: "A2"
        }
      ]
    };
    if (repair) {
      configuration.participants.push(
        { id: "m", name: "Manager", kind: "agent", autonomy: "A3" },
        { id: "c", name: "Fallback", kind: "agent", autonomy: "A2" }
      );
      configuration.assignments.forEach((a) => {
        a.manager_assignment_id = "m";
      });
      configuration.assignments.push(
        {
          id: "m",
          participant_id: "m",
          department_id: "d",
          manager_assignment_id: null,
          role: "manager",
          title: "Manager",
          autonomy: "A3"
        },
        {
          id: "c",
          participant_id: "c",
          department_id: "d",
          manager_assignment_id: "m",
          role: "executor",
          title: "Fallback",
          autonomy: "A2"
        }
      );
    }
    const org = orgStore.createOrganization(owner, owner, "parallel", configuration);
    const plan = orgStore.createOrganizationTaskPlan(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "parallel-plan",
        expected_version: org.version,
        title: "Parallel research",
        nodes: [
          {
            id: "left",
            title: "Left",
            goal: "Gather evidence A",
            depends_on: [],
            assignment_id: "a"
          },
          {
            id: "right",
            title: "Right",
            goal: "Gather evidence B",
            depends_on: [],
            assignment_id: "b"
          },
          {
            id: "join",
            title: "Join",
            goal: "Combine both verified findings",
            depends_on: ["left", "right"],
            assignment_id: "a"
          }
        ]
      },
      validateOrganizationTaskPlan
    );
    const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
    const app = Fastify();
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => ({
          owner_id: owner,
          actor_id: owner,
          actor_kind: "owner",
          assurance: "local",
          session_id: owner,
          authenticated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60_000).toISOString()
        })
      });
      const base =
        "/api/v1/stars/organizations/" +
        encodeURIComponent(org.team_scope) +
        "/task-plans/" +
        plan.id;
      const body = {
        project_id: f.project.id,
        graph_id: graph.id,
        expected_graph_version: graph.version,
        expected_plan_version: plan.version,
        expected_organization_version: org.version,
        node_ids: ["left", "right", "join"],
        max_parallel: 2,
        wait_minutes: 5,
        acknowledge_cost: true,
        acknowledge_dependency_sharing: true,
        confirm: true
      };
      const arm = (payload: Record<string, unknown>) =>
        app.inject({
          method: "POST",
          url: base + "/run-parallel",
          payload
        });
      expect((await arm({ ...body, node_ids: ["join"] })).statusCode).toBe(409);
      expect((await arm({ ...body, acknowledge_dependency_sharing: false })).statusCode).toBe(400);
      if (scenario === "two organizations") {
        const other = orgStore.createOrganization(owner, owner, "second-team", {
          ...configuration,
          name: "Second team"
        });
        const secondPlan = orgStore.createOrganizationTaskPlan(
          other.team_scope,
          owner,
          owner,
          {
            client_request_id: "second-plan",
            expected_version: other.version,
            title: "Second research",
            nodes: [
              {
                id: "left",
                title: "Other left",
                goal: "Distinct second finding",
                depends_on: [],
                assignment_id: "a"
              }
            ]
          },
          validateOrganizationTaskPlan
        );
        const second = f.dag.stageOrganizationPlan(f.project.id, owner, owner, secondPlan, other);
        expect((await arm({ ...body, node_ids: ["left"], max_parallel: 1 })).statusCode).toBe(200);
        f.dag.armOrganizationParallel(
          f.project.id,
          owner,
          second.id,
          second.version,
          ["left"],
          1,
          5,
          secondPlan,
          other
        );
        f.dag.advance();
        const ids = [graph, second].map(
          (g) => f.dag.get(g.id, owner)!.nodes.find((n) => n.id === "left")!.attempts[0]!.work_id
        );
        expect(new Set(ids).size).toBe(2);
        expect(f.store.organizationActiveSlots(owner, org).get("a")).toBe(1);
        expect(f.store.organizationActiveSlots(owner, other).get("a")).toBe(1);
        await Promise.all(ids.map((id) => f.coordinator.execute(id, owner)));
        f.dag.advance();
        expect(entered).toBe(2);
        expect(f.calls.filter((call) => call.task_type === "manager_work_review")).toHaveLength(2);
        for (const [index, g] of [graph, second].entries()) {
          const updated = f.dag.get(g.id, owner)!;
          expect(updated.organization_parallel?.status).toBe("completed");
          const artifacts = updated.nodes.find((n) => n.id === "left")!.artifacts;
          expect(artifacts.map((file) => file.work_id)).toEqual([ids[index]]);
          expect(f.store.get(ids[index]!, owner)?.review?.verdict).toBe("PASS");
        }
        return;
      }
      expect((await arm(body)).statusCode).toBe(200);
      expect(f.store.list(f.project.id, owner)).toHaveLength(0);
      f.dag.advance();
      f.dag.advance();
      const wave = f.dag.get(graph.id, owner)!;
      const left = wave.nodes.find((n) => n.id === "left")!.attempts[0]!.work_id;
      const right = wave.nodes.find((n) => n.id === "right")!.attempts[0]!.work_id;
      expect(wave.nodes.find((n) => n.id === "join")?.attempts).toHaveLength(0);
      expect(f.store.list(f.project.id, owner)).toHaveLength(2);
      expect(f.calls).toHaveLength(0);
      if (repair) {
        await f.coordinator.execute(left, owner);
        if (queuedHandoff) {
          const fresh = f.dag.get(graph.id, owner)!;
          f.dag.pauseOrganizationParallel(graph.id, owner, fresh.version);
        } else await f.coordinator.execute(right, owner);
        f.dag.advance();
        const paused = f.dag.get(graph.id, owner)!;
        expect(paused.organization_parallel).toMatchObject({
          status: "paused",
          reason: queuedHandoff ? "OWNER_PAUSED" : "PARALLEL_TASK_FAILED"
        });
        const common = {
          project_id: f.project.id,
          graph_id: graph.id,
          expected_graph_version: paused.version,
          expected_plan_version: plan.version,
          expected_organization_version: org.version,
          confirm: true,
          acknowledge_cost: true
        };
        const replace = (candidate: string) =>
          app.inject({
            method: "POST",
            url: base + "/reassign",
            payload: {
              ...common,
              node_id: "right",
              previous_work_id: right,
              replacement_assignment_id: candidate,
              reason: "Verify sources independently"
            }
          });
        const resume = () =>
          app.inject({
            method: "POST",
            url: base + "/resume-parallel",
            payload: {
              ...common,
              expected_graph_version: f.dag.get(graph.id, owner)!.version,
              acknowledge_dependency_sharing: true
            }
          });
        if (!queuedHandoff) expect((await resume()).statusCode).toBe(409);
        const candidates = () =>
          app.inject({
            method: "GET",
            url:
              base +
              "/reassignment-candidates?" +
              new URLSearchParams({
                graph_id: graph.id,
                node_id: "right",
                expected_organization_version: String(org.version),
                expected_plan_version: String(plan.version)
              }).toString()
          });
        expect(
          (await candidates())
            .json<{ candidates: { assignment_id: string }[] }>()
            .candidates.map((c) => c.assignment_id)
        ).toEqual(["a", "c"]);
        expect((await replace("m")).statusCode).toBe(409);
        const receipt = await replace("c");
        expect(receipt.statusCode, receipt.body).toBe(200);
        const replacement = receipt.json<{ work_id: string }>().work_id;
        expect((await replace("c")).json()).toEqual(receipt.json());
        expect((await candidates()).json<{ candidates: unknown[] }>().candidates).toEqual([]);
        expect((await replace("a")).statusCode).toBe(409);
        await f.coordinator.execute(replacement, owner);
        expect(f.calls).toHaveLength(queuedHandoff ? 3 : 6);
        if (queuedHandoff) {
          expect(f.store.get(right, owner)).toMatchObject({
            status: "failed",
            error_code: "REPLACED_BEFORE_START",
            model_requests: 0
          });
          await f.coordinator.execute(right, owner);
          expect(f.calls).toHaveLength(3);
        }
        expect(f.store.pending()).toEqual([]);
        if (scenario === "restart with replacement") {
          const original = f.store.runtime
            .artifacts(f.project.id, owner, left)
            .find((a) => a.published)!;
          f.close();
          const restored = await fixture({ path, maxConcurrentWork: 2 });
          restored.store.recover();
          restored.dag.recoverAutomation();
          restored.dag.reconcileAll();
          restored.dag.advance();
          const held = restored.dag.get(graph.id, owner)!;
          expect(held.organization_parallel?.status).toBe("paused");
          expect(restored.store.pending()).toEqual([]);
          expect(restored.calls).toHaveLength(0);
          restored.dag.resumeOrganizationParallel(
            f.project.id,
            owner,
            graph.id,
            held.version,
            plan,
            org
          );
          expect(restored.store.pending().map((w) => w.id)).toEqual([replacement]);
          await restored.coordinator.execute(replacement, owner);
          restored.dag.advance();
          const merged = restored.dag.get(graph.id, owner)!.nodes.find((n) => n.id === "join")!
            .attempts[0]!;
          const corrected = restored.store.runtime
            .artifacts(f.project.id, owner, replacement)
            .find((a) => a.published)!;
          expect(merged.source_artifact_ids.sort()).toEqual([original.id, corrected.id].sort());
          await restored.coordinator.execute(merged.work_id, owner);
          restored.dag.advance();
          expect(restored.dag.get(graph.id, owner)?.organization_parallel?.status).toBe(
            "completed"
          );
          expect(restored.calls).toHaveLength(6);
          expect(restored.store.list(f.project.id, owner)).toHaveLength(4);
          return;
        }
        const resumed = await resume();
        expect(resumed.statusCode, resumed.body).toBe(200);
        expect(f.store.pending().map((w) => w.id)).toEqual([replacement]);
        await f.coordinator.execute(replacement, owner);
        f.dag.advance();
        const next = f.dag.get(graph.id, owner)!;
        expect(next.nodes.find((n) => n.id === "left")?.attempts).toEqual(
          paused.nodes.find((n) => n.id === "left")?.attempts
        );
        expect(next.nodes.find((n) => n.id === "right")?.attempts.map((a) => a.work_id)).toEqual([
          right,
          replacement
        ]);
        const joined = next.nodes.find((n) => n.id === "join")!;
        if (scenario === "replacement rejected") {
          expect(next.organization_parallel?.status).toBe("stopped");
          expect((await resume()).statusCode).toBe(409);
          expect(joined.attempts).toHaveLength(0);
          expect(f.calls).toHaveLength(9);
          return;
        }
        const refs = [left, replacement].map(
          (id) => f.store.runtime.artifacts(f.project.id, owner, id).find((a) => a.published)!.id
        );
        expect(joined.attempts[0]?.source_artifact_ids.sort()).toEqual(refs.sort());
        await f.coordinator.execute(joined.attempts[0]!.work_id, owner);
        f.dag.advance();
        expect(f.dag.get(graph.id, owner)?.organization_parallel?.status).toBe("completed");
        expect(f.calls).toHaveLength(queuedHandoff ? 9 : 12);
        return;
      }
      if (scenario === "pause during execution") {
        const execution = f.coordinator.execute(left, owner);
        await running;
        try {
          const version = f.dag.get(graph.id, owner)!.version;
          const response = await app.inject({
            method: "POST",
            url: base + "/pause-parallel",
            payload: { graph_id: graph.id, expected_graph_version: version }
          });
          expect(response.statusCode, response.body).toBe(200);
          expect(f.store.pending()).toEqual([]);
          await f.coordinator.execute(right, owner);
          expect(f.store.get(right, owner)?.status).toBe("queued");
          expect(f.calls).toHaveLength(1);
        } finally {
          unlock();
          await execution;
        }
        f.dag.advance();
        expect(f.store.get(left, owner)?.status).toBe("completed");
        expect(f.calls).toHaveLength(3);
        const paused = f.dag.get(graph.id, owner)!;
        expect(paused.organization_parallel?.reason).toBe("OWNER_PAUSED");
        f.dag.resumeOrganizationParallel(f.project.id, owner, graph.id, paused.version, plan, org);
        expect(f.store.pending().map((w) => w.id)).toEqual([right]);
        await f.coordinator.execute(right, owner);
        f.dag.advance();
        expect(f.store.list(f.project.id, owner)).toHaveLength(3);
        return;
      }
      if (scenario === "simultaneous") {
        await Promise.all([
          f.coordinator.execute(left, owner),
          f.coordinator.execute(right, owner)
        ]);
        expect(entered).toBe(2);
        expect(f.calls).toHaveLength(6);
        f.dag.advance();
        expect(f.store.list(f.project.id, owner)).toHaveLength(3);
        return;
      }
      if (
        [
          "partial restart",
          "stop after restart",
          "restart changed policy",
          "interrupted attempt",
          "suspended agent"
        ].includes(scenario)
      ) {
        await f.coordinator.execute(left, owner);
        const artifact = f.store.runtime
          .artifacts(f.project.id, owner, left)
          .find((a) => a.published)!;
        expect(f.calls).toHaveLength(3);
        if (scenario === "interrupted attempt")
          expect(f.store.claim(f.store.get(right, owner)!)).toBeTruthy();
        const other = orgStore.createOrganization(owner, owner, "separate", {
          ...configuration,
          name: "Other"
        });
        f.close();
        const r = await fixture({ path, maxConcurrentWork: 2 });
        r.store.recover();
        r.dag.recoverAutomation();
        r.dag.reconcileAll();
        r.dag.advance();
        const paused = r.dag.get(graph.id, owner)!;
        expect(paused.organization_parallel).toMatchObject({
          status: "paused",
          reason: "RESTART_REQUIRES_RESUME"
        });
        expect(r.store.pending()).toEqual([]);
        expect(r.store.liveWorkCount()).toBe(0);
        await r.coordinator.execute(right, owner);
        expect(r.calls).toHaveLength(0);
        const api = Fastify();
        try {
          registerStarsMissionRoutes({
            app: api,
            store: new StarsMissionStore(r.db.sqlite),
            orgStore: new StarsOrgStore(r.db.sqlite),
            dag: r.dag,
            identityFor: () => ({
              owner_id: owner,
              actor_id: owner,
              actor_kind: "owner",
              assurance: "local",
              session_id: owner,
              authenticated_at: new Date().toISOString(),
              expires_at: new Date(Date.now() + 60000).toISOString()
            })
          });
          const resume = {
            project_id: f.project.id,
            graph_id: graph.id,
            expected_graph_version: paused.version,
            expected_plan_version: plan.version,
            expected_organization_version: org.version,
            confirm: true,
            acknowledge_cost: true,
            acknowledge_dependency_sharing: true
          };
          const send = (change: Record<string, unknown> = {}, url = base) =>
            api.inject({
              method: "POST",
              url: url + "/resume-parallel",
              payload: { ...resume, ...change }
            });
          expect((await send({ acknowledge_cost: false })).statusCode).toBe(400);
          expect((await send({ max_parallel: 4 })).statusCode).toBe(400);
          expect((await send({ expected_graph_version: wave.version })).statusCode).toBe(409);
          expect(
            (
              await send(
                {},
                base.replace(
                  encodeURIComponent(org.team_scope),
                  encodeURIComponent(other.team_scope)
                )
              )
            ).statusCode
          ).toBe(404);
          const clock = vi
            .spyOn(Date, "now")
            .mockReturnValue(Date.parse(paused.organization_parallel!.expires_at));
          try {
            expect((await send()).statusCode).toBe(409);
            expect(r.dag.get(graph.id, owner)?.version).toBe(paused.version);
          } finally {
            clock.mockRestore();
          }
          if (scenario === "stop after restart") {
            const stopped = await api.inject({
              method: "POST",
              url: base + "/stop-parallel",
              payload: { graph_id: graph.id, expected_graph_version: paused.version }
            });
            expect(stopped.statusCode).toBe(200);
            expect(
              (await send({ expected_graph_version: r.dag.get(graph.id, owner)!.version }))
                .statusCode
            ).toBe(409);
            return;
          }
          if (scenario === "restart changed policy")
            r.policy.updateProfile({
              projectId: f.project.id,
              baseLevel: "A2",
              overrides: [],
              expectedVersion: r.policy.getProfile(f.project.id)!.version
            });
          if (scenario === "suspended agent") {
            new StarsOrgStore(r.db.sqlite).replaceOrganization(
              org.team_scope,
              owner,
              owner,
              org.version,
              {
                ...configuration,
                participants: configuration.participants.map((p) =>
                  p.id === "b" ? { ...p, status: "paused" } : p
                )
              }
            );
          }
          const result = await send();
          if (scenario !== "partial restart") {
            expect(result.statusCode, result.body).toBe(409);
            expect(r.calls).toHaveLength(0);
            return;
          }
          expect(result.statusCode, result.body).toBe(200);
          expect((await send()).statusCode).toBe(409);
          expect(r.dag.get(graph.id, owner)?.organization_parallel).toEqual(
            wave.organization_parallel
          );
          expect(r.store.pending().map((w) => w.id)).toEqual([right]);
          await r.coordinator.execute(right, owner);
          r.dag.advance();
          const joinWork = r.dag.get(graph.id, owner)!.nodes.find((n) => n.id === "join")!
            .attempts[0]!;
          expect(joinWork.source_artifact_ids).toContain(artifact.id);
          await r.coordinator.execute(joinWork.work_id, owner);
          r.dag.advance();
          expect(r.calls).toHaveLength(6);
          expect(r.store.list(f.project.id, owner)).toHaveLength(3);
          expect(r.dag.get(graph.id, owner)?.organization_parallel?.status).toBe("completed");
        } finally {
          await api.close();
        }
        return;
      }
      if (scenario === "stop") {
        const stopped = await app.inject({
          method: "POST",
          url: base + "/stop-parallel",
          payload: { graph_id: graph.id, expected_graph_version: wave.version }
        });
        expect(stopped.statusCode).toBe(200);
      } else if (scenario === "restart") {
        f.dag.recoverAutomation();
      } else if (scenario === "revoke policy") {
        f.policy.updateProfile({
          projectId: f.project.id,
          baseLevel: "A2",
          overrides: [],
          expectedVersion: f.policy.getProfile(f.project.id)!.version
        });
      }
      if (["stop", "restart", "revoke policy"].includes(scenario)) {
        f.dag.advance();
        await f.coordinator.execute(left, owner);
        await f.coordinator.execute(right, owner);
        expect(f.calls).toHaveLength(0);
        expect(
          f.dag.get(graph.id, owner)?.nodes.find((n) => n.id === "join")?.attempts
        ).toHaveLength(0);
        return;
      }
      await f.coordinator.execute(left, owner);
      f.dag.advance();
      expect(f.store.list(f.project.id, owner)).toHaveLength(2);
      await f.coordinator.execute(right, owner);
      const artifacts = [left, right].flatMap((id) =>
        f.store.runtime.artifacts(f.project.id, owner, id).filter((a) => a.published)
      );
      expect(artifacts).toHaveLength(2);
      if (scenario === "corrupt evidence") {
        f.db.sqlite
          .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
          .run("Corrupted bytes", artifacts[0]!.id);
        f.dag.advance();
        expect(f.dag.get(graph.id, owner)?.organization_parallel?.status).toBe("stopped");
        expect(f.store.list(f.project.id, owner)).toHaveLength(2);
        return;
      }
      f.dag.advance();
      f.dag.advance();
      const joined = f.dag.get(graph.id, owner)!.nodes.find((n) => n.id === "join")!;
      expect(joined.attempts).toHaveLength(1);
      expect(joined.attempts[0]!.source_artifact_ids.sort()).toEqual(
        artifacts.map((a) => a.id).sort()
      );
      const work = f.store.get(joined.attempts[0]!.work_id, owner)!;
      expect(JSON.stringify(work.materials)).toContain("Dependency evidence in a real file");
      await f.coordinator.execute(work.id, owner);
      f.dag.advance();
      expect(f.dag.get(graph.id, owner)?.organization_parallel?.status).toBe("completed");
      expect(f.calls).toHaveLength(9);
      expect(f.store.list(f.project.id, owner)).toHaveLength(3);
    } finally {
      await app.close();
    }
  }
);

it.each([
  "pass",
  "revise",
  "forged finding",
  "self review",
  "corrupt source",
  "correction cycle",
  "unchanged correction",
  "corrupt report"
] as const)("independently reviews pinned organization artifacts: %s", async (scenario) => {
  let sourceArtifact = "";
  let originalName = "";
  let originalContent = "";
  const f = await fixture({
    output: (request) => {
      const input = JSON.stringify(request.messages);
      if (
        request.task_type === "manager_work_draft" &&
        input.includes("Recheck corrected evidence")
      )
        return {
          files: [
            {
              name: "organization_quality.json",
              content: JSON.stringify({
                verdict: "PASS",
                summary: "Corrected evidence satisfies the criteria.",
                findings: []
              })
            }
          ]
        };
      if (
        request.task_type === "manager_work_draft" &&
        input.includes("Correct the original report")
      )
        return {
          files: [
            {
              name: originalName,
              content:
                scenario === "unchanged correction"
                  ? originalContent
                  : originalContent + "\nAdditional supporting evidence."
            }
          ]
        };
      if (
        request.task_type !== "manager_work_draft" ||
        !JSON.stringify(request.messages).includes("Evaluate the evidence independently")
      )
        return undefined;
      return {
        files: [
          {
            name: "organization_quality.json",
            content: JSON.stringify({
              verdict: scenario === "pass" ? "PASS" : "REVISE",
              summary: "Checked the supplied evidence against the criteria.",
              findings:
                scenario === "pass"
                  ? []
                  : [
                      {
                        severity: "major",
                        text: "The conclusion requires additional support.",
                        artifact_id: scenario === "forged finding" ? "unrelated" : sourceArtifact
                      }
                    ]
            })
          }
        ]
      };
    }
  });
  const orgStore = new StarsOrgStore(f.db.sqlite);
  const configuration: StarsOrganizationInput = {
    name: "Quality team",
    autonomy: "A3",
    departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A3" }],
    participants: [
      { id: "a", name: "Author", kind: "agent", autonomy: "A2" },
      { id: "b", name: "Reviewer", kind: "agent", autonomy: "A2" }
    ],
    assignments: [
      {
        id: "a",
        participant_id: "a",
        department_id: "d",
        manager_assignment_id: null,
        role: "executor",
        title: "Author",
        autonomy: "A2"
      },
      {
        id: "b",
        participant_id: "b",
        department_id: "d",
        manager_assignment_id: null,
        role: "executor",
        title: "Reviewer",
        autonomy: "A2"
      }
    ]
  };
  const org = orgStore.createOrganization(owner, owner, "quality", configuration);
  const plan = orgStore.createOrganizationTaskPlan(
    org.team_scope,
    owner,
    owner,
    {
      client_request_id: "quality-plan",
      expected_version: org.version,
      title: "Independent review",
      nodes: [
        {
          id: "source",
          title: "Source",
          goal: "Create a factual report",
          depends_on: [],
          assignment_id: "a"
        },
        {
          id: "review",
          title: "Review",
          goal: "Evaluate the evidence independently",
          depends_on: ["source"],
          assignment_id: scenario === "self review" ? "a" : "b"
        },
        {
          id: "revision",
          title: "Correction",
          goal: "Correct the original report",
          depends_on: ["review"],
          assignment_id: "a"
        },
        {
          id: "wrong-reviser",
          title: "Wrong correction",
          goal: "Correct the original report",
          depends_on: ["review"],
          assignment_id: "b"
        },
        {
          id: "duplicate-revision",
          title: "Duplicate correction",
          goal: "Correct the original report",
          depends_on: ["review"],
          assignment_id: "a"
        },
        {
          id: "recheck",
          title: "Recheck",
          goal: "Recheck corrected evidence",
          depends_on: ["revision"],
          assignment_id: "b"
        }
      ]
    },
    validateOrganizationTaskPlan
  );
  const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
  const app = Fastify();
  try {
    registerStarsMissionRoutes({
      app,
      store: new StarsMissionStore(f.db.sqlite),
      orgStore,
      dag: f.dag,
      identityFor: () => ({
        owner_id: owner,
        actor_id: owner,
        actor_kind: "owner",
        assurance: "local",
        session_id: owner,
        authenticated_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 60_000).toISOString()
      })
    });
    const base =
      "/api/v1/stars/organizations/" +
      encodeURIComponent(org.team_scope) +
      "/task-plans/" +
      plan.id;
    const common = {
      project_id: f.project.id,
      graph_id: graph.id,
      expected_graph_version: graph.version,
      expected_plan_version: plan.version,
      expected_organization_version: org.version,
      confirm: true,
      acknowledge_cost: true
    };
    const dispatched = await app.inject({
      method: "POST",
      url: base + "/dispatch",
      payload: {
        ...common,
        node_id: "source"
      }
    });
    expect(dispatched.statusCode).toBe(200);
    const source = dispatched.json<{ work_id: string }>().work_id;
    await f.coordinator.execute(source, owner);
    const original = f.store.runtime
      .artifacts(f.project.id, owner, source)
      .find((a) => a.published)!;
    sourceArtifact = original.id;
    originalName = original.name;
    originalContent = f.store.runtime.verifiedArtifact(f.project.id, owner, original.id)!.content;
    const body = {
      ...common,
      expected_graph_version: f.dag.get(graph.id, owner)!.version,
      reviewer_node_id: "review",
      source_node_id: "source",
      source_work_id: source,
      artifact_refs: [{ id: original.id, sha256: original.sha256 }],
      criteria: "Check factual support and internal consistency.",
      acknowledge_dependency_sharing: true
    };
    const review = (payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: base + "/review-result",
        payload
      });
    expect((await review({ ...body, acknowledge_dependency_sharing: false })).statusCode).toBe(400);
    expect(
      (await review({ ...body, artifact_refs: [{ id: original.id, sha256: "0".repeat(64) }] }))
        .statusCode
    ).toBe(409);
    const accepted = await review(body);
    if (scenario === "self review") {
      expect(accepted.statusCode).toBe(409);
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      return;
    }
    expect(accepted.statusCode).toBe(200);
    const reviewer = accepted.json<{ work_id: string }>().work_id;
    expect((await review(body)).json()).toEqual(accepted.json());
    expect((await review({ ...body, criteria: "Changed criteria" })).statusCode).toBe(409);
    if (scenario === "corrupt source") {
      f.db.sqlite
        .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
        .run("Corrupted bytes", original.id);
    }
    await f.coordinator.execute(reviewer, owner);
    const qs = new URLSearchParams({
      graph_id: graph.id,
      reviewer_node_id: "review",
      expected_plan_version: String(plan.version),
      expected_organization_version: String(org.version)
    });
    const result = await app.inject({
      method: "GET",
      url: base + "/quality-result?" + qs.toString()
    });
    expect(result.statusCode).toBe(200);
    const value = result.json<{
      report: { verdict: string } | null;
      owner_accepted: boolean;
      status: string;
    }>();
    expect(value.owner_accepted).toBe(false);
    if (scenario === "forged finding" || scenario === "corrupt source") {
      expect(value.report).toBeNull();
      expect(value.status).toBe("failed");
      if (scenario === "corrupt source") expect(f.calls).toHaveLength(3);
    } else {
      expect(value.report?.verdict).toBe(scenario === "pass" ? "PASS" : "REVISE");
      expect(
        f.store.runtime.verifiedArtifact(f.project.id, owner, original.id)?.metadata.sha256
      ).toBe(original.sha256);
      expect(
        f.calls
          .filter((call) => call.task_type === "manager_work_draft")
          .map((call) => call.agent_id)[0]
      ).not.toBe(
        f.calls
          .filter((call) => call.task_type === "manager_work_draft")
          .map((call) => call.agent_id)[1]
      );
    }
    expect(f.store.get(source, owner)?.status).toBe("completed");
    expect(f.store.list(f.project.id, owner)).toHaveLength(2);
    if (!value.report) return;
    const report = f.store.runtime
      .artifacts(f.project.id, owner, reviewer)
      .find((a) => a.published)!;
    const correction = {
      ...common,
      expected_graph_version: f.dag.get(graph.id, owner)!.version,
      revision_node_id: "revision",
      review_node_id: "review",
      review_work_id: reviewer,
      report_artifact_id: report.id,
      report_sha256: report.sha256,
      acknowledge_dependency_sharing: true
    };
    const revise = (payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: base + "/revise-result",
        payload
      });
    expect((await revise({ ...correction, report_sha256: "0".repeat(64) })).statusCode).toBe(409);
    expect((await revise({ ...correction, revision_node_id: "wrong-reviser" })).statusCode).toBe(
      409
    );
    if (scenario === "pass") {
      expect((await revise(correction)).statusCode).toBe(409);
      return;
    }
    if (!["correction cycle", "unchanged correction", "corrupt report"].includes(scenario)) return;
    const revised = await revise(correction);
    expect(revised.statusCode).toBe(200);
    const revisedId = revised.json<{ work_id: string }>().work_id;
    expect((await revise(correction)).json()).toEqual(revised.json());
    expect(
      (
        await revise({
          ...correction,
          revision_node_id: "duplicate-revision",
          expected_graph_version: f.dag.get(graph.id, owner)!.version
        })
      ).statusCode
    ).toBe(409);
    if (scenario === "corrupt report") {
      f.db.sqlite
        .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
        .run("Corrupted report", report.id);
    }
    await f.coordinator.execute(revisedId, owner);
    if (scenario !== "correction cycle") {
      expect(f.store.get(revisedId, owner)?.status).toBe("failed");
      if (scenario === "corrupt report") expect(f.calls).toHaveLength(6);
      expect(f.store.list(f.project.id, owner)).toHaveLength(3);
      return;
    }
    expect(f.store.get(revisedId, owner)?.status).toBe("completed");
    expect(f.store.runtime.verifiedArtifact(f.project.id, owner, original.id)?.content).toBe(
      originalContent
    );
    const changed = f.store.runtime
      .artifacts(f.project.id, owner, revisedId)
      .find((a) => a.published)!;
    expect(changed.sha256).not.toBe(original.sha256);
    const recheck = {
      ...body,
      expected_graph_version: f.dag.get(graph.id, owner)!.version,
      reviewer_node_id: "recheck",
      source_node_id: "revision",
      source_work_id: revisedId,
      artifact_refs: [{ id: changed.id, sha256: changed.sha256 }]
    };
    expect((await review({ ...recheck, criteria: "Weaker criteria" })).statusCode).toBe(409);
    const rechecked = await review(recheck);
    expect(rechecked.statusCode).toBe(200);
    await f.coordinator.execute(rechecked.json<{ work_id: string }>().work_id, owner);
    qs.set("reviewer_node_id", "recheck");
    const final = await app.inject({
      method: "GET",
      url: base + "/quality-result?" + qs.toString()
    });
    expect(final.statusCode).toBe(200);
    expect(final.json<{ report: { verdict: string }; owner_accepted: boolean }>()).toMatchObject({
      report: { verdict: "PASS" },
      owner_accepted: false
    });
    expect(f.store.list(f.project.id, owner)).toHaveLength(4);
  } finally {
    await app.close();
  }
});

it.each(["create", "outside assignment", "cycle", "critic rejects", "stale roster"] as const)(
  "creates only an owner-confirmed reviewed manager plan: %s",
  async (scenario) => {
    const f = await fixture({
      output: (request) => {
        if (!JSON.stringify(request.messages).includes("Design a new research plan"))
          return undefined;
        if (request.task_type === "manager_work_draft") {
          return {
            files: [
              {
                name: "organization_new_tasks.json",
                content: JSON.stringify({
                  title: "New research",
                  nodes: [
                    {
                      id: "research",
                      title: "Research",
                      goal: "Gather new evidence",
                      assignment_id: scenario === "outside assignment" ? "outside" : "worker",
                      depends_on: scenario === "cycle" ? ["analysis"] : []
                    },
                    {
                      id: "analysis",
                      title: "Analysis",
                      goal: "Synthesize evidence",
                      assignment_id: "worker",
                      depends_on: ["research"]
                    }
                  ]
                })
              }
            ]
          };
        }
        if (request.task_type === "manager_work_review" && scenario === "critic rejects")
          return { verdict: "FAIL", reason: "Proposal did not satisfy the goal." };
        return undefined;
      }
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const configuration: StarsOrganizationInput = {
      name: "Planning team",
      autonomy: "A3",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A3" }],
      participants: [
        { id: "m", name: "Manager", kind: "agent", autonomy: "A3" },
        { id: "w", name: "Researcher", kind: "agent", autonomy: "A2" },
        { id: "o", name: "Outside", kind: "agent", autonomy: "A2" }
      ],
      assignments: [
        {
          id: "manager",
          participant_id: "m",
          department_id: "d",
          manager_assignment_id: null,
          role: "manager",
          title: "Manager",
          autonomy: "A3"
        },
        {
          id: "worker",
          participant_id: "w",
          department_id: "d",
          manager_assignment_id: "manager",
          role: "executor",
          title: "Researcher",
          autonomy: "A2"
        },
        {
          id: "outside",
          participant_id: "o",
          department_id: "d",
          manager_assignment_id: null,
          role: "executor",
          title: "Outside",
          autonomy: "A2"
        }
      ]
    };
    const org = orgStore.createOrganization(owner, owner, "new-tasks", configuration);
    const plan = orgStore.createOrganizationTaskPlan(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "new-tasks-plan",
        expected_version: org.version,
        title: "Manager brief",
        nodes: [
          {
            id: "manager",
            title: "Planning",
            goal: "Design a new research plan",
            depends_on: [],
            assignment_id: "manager"
          }
        ]
      },
      validateOrganizationTaskPlan
    );
    const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
    const app = Fastify();
    let identity: IdentityContext = {
      owner_id: owner,
      actor_id: owner,
      actor_kind: "owner",
      assurance: "local",
      session_id: owner,
      authenticated_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 60_000).toISOString()
    };
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => identity
      });
      const base = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
      const endpoint = base + "/task-plans/" + plan.id;
      const common = {
        project_id: f.project.id,
        graph_id: graph.id,
        expected_graph_version: graph.version,
        expected_plan_version: plan.version,
        expected_organization_version: org.version,
        confirm: true
      };
      const dispatch = (assignment_ids: string[]) =>
        app.inject({
          method: "POST",
          url: endpoint + "/dispatch",
          payload: {
            ...common,
            node_id: "manager",
            acknowledge_cost: true,
            creation: { assignment_ids }
          }
        });
      expect((await dispatch(["outside"])).statusCode).toBe(409);
      const admitted = await dispatch(["worker"]);
      expect(admitted.statusCode).toBe(200);
      const source = admitted.json<{ work_id: string }>().work_id;
      expect((await dispatch(["worker"])).json()).toEqual(admitted.json());
      await f.coordinator.execute(source, owner);
      expect(orgStore.organizationTaskPlans(org.team_scope, owner).items).toHaveLength(1);
      const file = f.store.runtime
        .artifacts(f.project.id, owner, source)
        .find((a) => a.name === "organization_new_tasks.json" && a.published);
      if (["outside assignment", "cycle", "critic rejects"].includes(scenario)) {
        expect(file).toBeUndefined();
        expect(f.store.get(source, owner)?.status).toBe("failed");
        return;
      }
      expect(file).toBeDefined();
      const payload = {
        ...common,
        expected_graph_version: f.dag.get(graph.id, owner)!.version,
        manager_work_id: source,
        artifact_sha256: file!.sha256
      };
      const apply = (body: Record<string, unknown> = payload) =>
        app.inject({
          method: "POST",
          url: endpoint + "/apply-task-creation",
          payload: body
        });
      expect((await apply({ ...payload, artifact_sha256: "0".repeat(64) })).statusCode).toBe(409);
      identity = { ...identity, actor_id: "worker" };
      expect((await apply()).statusCode).toBe(403);
      identity = { ...identity, actor_id: owner };
      if (scenario === "stale roster") {
        orgStore.replaceOrganization(org.team_scope, owner, owner, org.version, {
          ...configuration,
          participants: configuration.participants.map((p) =>
            p.id === "w" ? { ...p, status: "paused" } : p
          )
        });
        expect((await apply()).statusCode).toBe(409);
        expect(orgStore.organizationTaskPlans(org.team_scope, owner).items).toHaveLength(1);
        return;
      }
      const result = await apply();
      expect(result.statusCode).toBe(200);
      const receipt = result.json<{
        plan_id: string;
        graph_id: string;
        execution_enabled: boolean;
      }>();
      expect(receipt.execution_enabled).toBe(false);
      expect((await apply()).json()).toEqual(receipt);
      const child = orgStore
        .organizationTaskPlans(org.team_scope, owner)
        .items.find((p) => p.id === receipt.plan_id)!;
      expect(child.manager_origin).toEqual({
        plan_id: plan.id,
        graph_id: graph.id,
        work_id: source,
        artifact_sha256: file!.sha256
      });
      expect(child.input.nodes.map((n) => n.assignment_id)).toEqual(["worker", "worker"]);
      expect(child.input.nodes[1]?.depends_on).toEqual(["research"]);
      expect(
        (await app.inject({ method: "POST", url: base + "/task-plans", payload: child.input }))
          .statusCode
      ).toBe(409);
      const staged = f.dag.get(receipt.graph_id, owner)!;
      expect(staged.nodes.every((n) => n.attempts.length === 0)).toBe(true);
      f.dag.advance();
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      const launched = await app.inject({
        method: "POST",
        url: base + "/task-plans/" + child.id + "/dispatch",
        payload: {
          ...common,
          graph_id: staged.id,
          expected_graph_version: staged.version,
          expected_plan_version: child.version,
          node_id: "research",
          acknowledge_cost: true
        }
      });
      expect(launched.statusCode).toBe(200);
      expect(f.store.list(f.project.id, owner)).toHaveLength(2);
      expect(f.calls).toHaveLength(3);
      expect(orgStore.organizationTaskPlans(org.team_scope, owner).items).toHaveLength(2);
    } finally {
      await app.close();
    }
  }
);

it.each(["propose", "no action", "insufficient", "invalid report", "cancel before claim"] as const)(
  "evaluates a due organization initiative without launching proposed tasks: %s",
  async (scenario) => {
    const f = await fixture({
      output: (request) => {
        if (
          request.task_type !== "manager_work_draft" ||
          !JSON.stringify(request.messages).includes("Evaluate current research needs")
        )
          return undefined;
        return {
          files: [
            {
              name: "organization_initiative.json",
              content: JSON.stringify({
                decision:
                  scenario === "no action"
                    ? "NO_ACTION"
                    : scenario === "insufficient"
                      ? "INSUFFICIENT_CONTEXT"
                      : "PROPOSE",
                summary: "Evaluation of the supplied context.",
                proposed_tasks:
                  scenario === "no action" ||
                  scenario === "insufficient" ||
                  scenario === "invalid report"
                    ? []
                    : ["Review the research backlog"]
              })
            }
          ]
        };
      }
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const configuration: StarsOrganizationInput = {
      name: "Initiative team",
      autonomy: "A2",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A2" }],
      participants: [{ id: "a", name: "Analyst", kind: "agent", autonomy: "A2" }],
      assignments: [
        {
          id: "a",
          participant_id: "a",
          department_id: "d",
          manager_assignment_id: null,
          role: "executor",
          title: "Analyst",
          autonomy: "A2"
        }
      ]
    };
    const org = orgStore.createOrganization(owner, owner, "initiative-evaluation", configuration);
    const app = Fastify();
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => ({
          owner_id: owner,
          actor_id: owner,
          actor_kind: "owner",
          assurance: "local",
          session_id: owner,
          authenticated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60_000).toISOString()
        })
      });
      const base = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
      const due = new Date(Date.now() + 3600000).toISOString();
      const rule = orgStore.createProactiveRule(
        org.team_scope,
        owner,
        owner,
        {
          client_request_id: "evaluation",
          expected_organization_version: org.version,
          assignment_id: "a",
          title: "Research review",
          goal: "Evaluate current research needs",
          due_at: due,
          mode: "once"
        },
        canProposeOrganizationInitiative
      );
      const body = {
        project_id: f.project.id,
        expected_version: rule.version,
        expected_organization_version: org.version,
        context: "Three research topics are waiting.",
        confirm: true,
        acknowledge_cost: true
      };
      const evaluate = (payload: Record<string, unknown>) =>
        app.inject({
          method: "POST",
          url: base + "/initiatives/" + rule.id + "/evaluate",
          payload
        });
      expect((await evaluate(body)).statusCode).toBe(409);
      expect(orgStore.collectProactiveRules(due, canProposeOrganizationInitiative)).toBe(1);
      expect(f.store.list(f.project.id, owner)).toHaveLength(0);
      const pending = { ...body, expected_version: rule.version + 1 };
      expect((await evaluate({ ...pending, acknowledge_cost: false })).statusCode).toBe(400);
      const admitted = await evaluate(pending);
      expect(admitted.statusCode).toBe(200);
      const receipt = admitted.json<{
        plan_id: string;
        graph_id: string;
        work_id: string;
        proposed_tasks_execution_enabled: boolean;
      }>();
      expect(receipt.proposed_tasks_execution_enabled).toBe(false);
      expect((await evaluate(pending)).json()).toEqual(receipt);
      expect((await evaluate({ ...pending, context: "Altered context" })).statusCode).toBe(409);
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      const plan = orgStore.organizationTaskPlans(org.team_scope, owner).items[0]!;
      expect(plan.initiative_origin?.rule_id).toBe(rule.id);
      if (scenario === "cancel before claim") {
        const cancel = await app.inject({
          method: "POST",
          url: base + "/initiatives/" + rule.id + "/review",
          payload: { expected_version: pending.expected_version, action: "cancel" }
        });
        expect(cancel.statusCode).toBe(200);
        expect((await evaluate(pending)).statusCode).toBe(409);
      }
      await f.coordinator.execute(receipt.work_id, owner);
      const result = f.store.get(receipt.work_id, owner)!;
      const published = f.store.runtime
        .artifacts(f.project.id, owner, receipt.work_id)
        .filter((a) => a.published);
      if (scenario === "cancel before claim" || scenario === "invalid report") {
        expect(result.status).toBe("failed");
        expect(published).toHaveLength(0);
        if (scenario === "cancel before claim") expect(f.calls).toHaveLength(0);
      } else {
        expect(result.status).toBe("completed");
        expect(published).toHaveLength(1);
        expect(published[0]?.name).toBe("organization_initiative.json");
        expect(JSON.stringify(f.calls)).toContain("Three research topics are waiting.");
      }
      f.dag.advance();
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      expect(orgStore.organizationTaskPlans(org.team_scope, owner).items).toHaveLength(1);
    } finally {
      await app.close();
    }
  }
);

it.each([
  "repeat",
  "policy revoke",
  "cancel",
  "failed review",
  "expired",
  "restart",
  "restart after publication"
] as const)("honors a bounded scheduled organization evaluation grant: %s", async (scenario) => {
  const f = await fixture({
    output: (request) =>
      request.task_type === "manager_work_draft"
        ? {
            files: [
              {
                name: "organization_initiative.json",
                content: JSON.stringify({
                  decision: "NO_ACTION",
                  summary: "No further action.",
                  proposed_tasks: []
                })
              }
            ]
          }
        : request.task_type === "manager_work_review" && scenario === "failed review"
          ? { verdict: "FAIL", reason: "Insufficient review evidence" }
          : undefined
  });
  const orgStore = new StarsOrgStore(f.db.sqlite);
  const configuration: StarsOrganizationInput = {
    name: "Scheduled team",
    autonomy: "A4",
    departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A4" }],
    participants: [{ id: "a", name: "Analyst", kind: "agent", autonomy: "A4" }],
    assignments: [
      {
        id: "a",
        participant_id: "a",
        department_id: "d",
        manager_assignment_id: null,
        role: "executor",
        title: "Analyst",
        autonomy: "A4"
      }
    ]
  };
  const org = orgStore.createOrganization(owner, owner, "scheduled-evaluation", configuration);
  const currentPolicy = f.policy.getProfile(f.project.id)!;
  const due = new Date(Date.now() + 3600000).toISOString();
  const grant = {
    project_id: f.project.id,
    context: "Owner supplied context",
    expected_policy_version: currentPolicy.version,
    expires_at: new Date(Date.now() + 3 * 86400000).toISOString(),
    max_runs: 2,
    confirm: true as const,
    acknowledge_cost: true as const
  };
  expect(f.dag.automaticInitiativeAuthorized(grant, owner)).toBe(false);
  f.policy.updateProfile({
    projectId: f.project.id,
    baseLevel: "A4",
    overrides: [],
    expectedVersion: currentPolicy.version
  });
  grant.expected_policy_version = f.policy.getProfile(f.project.id)!.version;
  expect(f.dag.automaticInitiativeAuthorized(grant, owner)).toBe(true);
  expect(f.dag.automaticInitiativeAuthorized(grant, "other-owner")).toBe(false);
  const rule = orgStore.createProactiveRule(
    org.team_scope,
    owner,
    owner,
    {
      client_request_id: "scheduled",
      expected_organization_version: org.version,
      assignment_id: "a",
      title: "Research review",
      goal: "Evaluate current research needs",
      due_at: due,
      mode: "daily",
      automatic_evaluation: grant
    },
    canAutoEvaluateOrganizationInitiative
  );
  const tick = (now: string) => {
    orgStore.collectProactiveRules(now, canProposeOrganizationInitiative);
    f.dag.advanceScheduledInitiatives(orgStore, now);
    return orgStore.listProactiveRules(org.team_scope, owner).items[0]!;
  };
  expect(tick(new Date().toISOString()).status).toBe("scheduled");
  expect(f.store.list(f.project.id, owner)).toHaveLength(0);
  if (scenario === "expired") {
    expect(tick(grant.expires_at).status).toBe("blocked");
    expect(f.store.list(f.project.id, owner)).toHaveLength(0);
    return;
  }
  const first = tick(due);
  expect(first.automatic_run?.work_id).toBeTruthy();
  expect(tick(due).automatic_run).toEqual(first.automatic_run);
  expect(f.store.list(f.project.id, owner)).toHaveLength(1);
  expect(f.calls).toHaveLength(0);
  if (scenario === "policy revoke")
    f.policy.updateProfile({
      projectId: f.project.id,
      baseLevel: "A2",
      overrides: [],
      expectedVersion: grant.expected_policy_version
    });
  if (scenario === "cancel")
    orgStore.reviewProactiveRule(
      org.team_scope,
      owner,
      rule.id,
      {
        expected_version: first.version,
        action: "cancel"
      },
      canProposeOrganizationInitiative,
      () => null
    );
  if (scenario === "restart") {
    const restarted = new ManagerWorkCoordinator(f.deps);
    restarted.dag.recoverAutomation();
    const recovered = tick(due);
    expect(recovered.automatic_block_reason).toBe("RESTART_REQUIRES_NEW_GRANT");
    expect(recovered.automatic_run).toEqual(first.automatic_run);
    restarted.dag.recoverAutomation();
    expect(tick(due)).toEqual(recovered);
  }
  await f.coordinator.execute(first.automatic_run!.work_id, owner);
  if (scenario === "restart after publication") {
    const files = f.store.runtime.artifacts(f.project.id, owner, first.automatic_run!.work_id);
    expect(files.some((a) => a.published)).toBe(true);
    new ManagerWorkCoordinator(f.deps).dag.recoverAutomation();
    expect(tick(due).automatic_block_reason).toBe("RESTART_REQUIRES_NEW_GRANT");
    expect(f.store.runtime.artifacts(f.project.id, owner, first.automatic_run!.work_id)).toEqual(
      files
    );
    expect(f.store.get(first.automatic_run!.work_id, owner)?.status).toBe("completed");
    expect(f.calls).toHaveLength(3);
    expect(f.store.list(f.project.id, owner)).toHaveLength(1);
    return;
  }
  const after = tick(due);
  if (scenario !== "repeat") {
    expect(after.status).toBe(scenario === "cancel" ? "cancelled" : "blocked");
    expect(f.store.list(f.project.id, owner)).toHaveLength(1);
    if (scenario !== "failed review") expect(f.calls).toHaveLength(0);
    return;
  }
  expect(after.status).toBe("scheduled");
  expect(after.due_at > due).toBe(true);
  expect(after.automatic_run).toEqual(first.automatic_run);
  const second = tick(after.due_at);
  expect(second.automatic_run?.work_id).not.toBe(first.automatic_run?.work_id);
  expect(tick(after.due_at).automatic_run).toEqual(second.automatic_run);
  await f.coordinator.execute(second.automatic_run!.work_id, owner);
  expect(tick(after.due_at).status).toBe("completed");
  expect(f.store.list(f.project.id, owner)).toHaveLength(2);
  expect(f.calls).toHaveLength(6);
  expect(orgStore.organizationTaskPlans(org.team_scope, owner).items).toHaveLength(2);
});

it.each(["fresh evidence", "source changed", "forged reference"] as const)(
  "evaluates only explicit dynamic initiative snapshots: %s",
  async (scenario) => {
    let evaluation = false;
    const f = await fixture({
      output: (request) =>
        evaluation && request.task_type === "manager_work_draft"
          ? {
              files: [
                {
                  name: "organization_initiative.json",
                  content: JSON.stringify({
                    decision: "PROPOSE",
                    summary: "Review the selected task",
                    proposed_tasks: ["Review selected result"],
                    evidence_refs: [scenario === "forged reference" ? "unselected" : "source-1"]
                  })
                }
              ]
            }
          : undefined
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const config: StarsOrganizationInput = {
      name: "Dynamic team",
      autonomy: "A4",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A4" }],
      participants: [{ id: "a", name: "Analyst", kind: "agent", autonomy: "A4" }],
      assignments: [
        {
          id: "a",
          participant_id: "a",
          department_id: "d",
          manager_assignment_id: null,
          role: "executor",
          title: "Analyst",
          autonomy: "A4"
        }
      ]
    };
    const org = orgStore.createOrganization(owner, owner, "dynamic", config);
    const policy = f.policy.getProfile(f.project.id)!;
    f.policy.updateProfile({
      projectId: f.project.id,
      baseLevel: "A4",
      overrides: [],
      expectedVersion: policy.version
    });
    const sourcePlan = orgStore.createOrganizationTaskPlan(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "source",
        expected_version: org.version,
        title: "Source",
        nodes: [
          {
            id: "source",
            title: "Evidence",
            goal: "Create result.md",
            assignment_id: "a",
            depends_on: []
          }
        ]
      },
      validateOrganizationTaskPlan
    );
    const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, sourcePlan, org);
    const due = new Date(Date.now() + 3600000).toISOString();
    const grant = {
      project_id: f.project.id,
      context: "Evaluate selected evidence",
      expected_policy_version: f.policy.getProfile(f.project.id)!.version,
      expires_at: new Date(Date.now() + 3 * 86400000).toISOString(),
      max_runs: 2,
      confirm: true as const,
      acknowledge_cost: true as const,
      dynamic_sources: [{ graph_id: graph.id, node_id: "source", artifact_names: ["result.md"] }]
    };
    expect(f.dag.initiativeSourcesAuthorized(grant, owner, org.team_scope, org.version)).toBe(true);
    expect(
      f.dag.initiativeSourcesAuthorized(grant, "other-owner", org.team_scope, org.version)
    ).toBe(false);
    expect(f.dag.initiativeSourcesAuthorized(grant, owner, "foreign-scope", org.version)).toBe(
      false
    );
    expect(
      f.dag.initiativeSourcesAuthorized(
        {
          ...grant,
          dynamic_sources: [
            { ...grant.dynamic_sources[0]!, artifact_names: ["organization_initiative.json"] }
          ]
        },
        owner,
        org.team_scope,
        org.version
      )
    ).toBe(false);
    const rule = orgStore.createProactiveRule(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "dynamic",
        expected_organization_version: org.version,
        assignment_id: "a",
        title: "Evaluate",
        goal: "Assess selected project evidence",
        due_at: due,
        mode: "daily",
        automatic_evaluation: grant
      },
      canAutoEvaluateOrganizationInitiative
    );
    const tick = (now: string) => {
      orgStore.collectProactiveRules(now, canProposeOrganizationInitiative);
      f.dag.advanceScheduledInitiatives(orgStore, now);
      return orgStore
        .listProactiveRules(org.team_scope, owner)
        .items.find((r) => r.id === rule.id)!;
    };
    const first = tick(due);
    const firstId = first.automatic_run!.work_id;
    const snapshot = f.store.get(firstId, owner)!.dag_binding!.organization_initiative!
      .dynamic_evidence!;
    expect(snapshot[0]?.work_id).toBeNull();
    expect(snapshot[0]?.artifacts).toEqual([]);
    if (scenario === "source changed") {
      const latest = f.dag.get(graph.id, owner)!;
      f.dag.dispatchOrganizationNode(
        f.project.id,
        owner,
        owner,
        graph.id,
        latest.version,
        "source",
        sourcePlan,
        org
      );
      evaluation = true;
      await f.coordinator.execute(firstId, owner);
      expect(f.calls).toHaveLength(0);
      expect(tick(due).status).toBe("blocked");
      return;
    }
    evaluation = true;
    await f.coordinator.execute(firstId, owner);
    if (scenario === "forged reference") {
      expect(tick(due).status).toBe("blocked");
      expect(
        f.store.runtime.artifacts(f.project.id, owner, firstId).filter((a) => a.published)
      ).toHaveLength(0);
      return;
    }
    const after = tick(due);
    expect(after.status).toBe("scheduled");
    evaluation = false;
    const latest = f.dag.get(graph.id, owner)!;
    const sourceWork = f.dag.dispatchOrganizationNode(
      f.project.id,
      owner,
      owner,
      graph.id,
      latest.version,
      "source",
      sourcePlan,
      org
    );
    await f.coordinator.execute(sourceWork.id, owner);
    f.dag.advance();
    expect(f.store.get(sourceWork.id, owner)?.status).toBe("completed");
    evaluation = true;
    const second = tick(after.due_at);
    const secondId = second.automatic_run!.work_id;
    const evidence = f.store.get(secondId, owner)!.dag_binding!.organization_initiative!
      .dynamic_evidence!;
    expect(evidence[0]?.work_id).toBe(sourceWork.id);
    expect(evidence[0]?.reviewed).toBe(true);
    expect(evidence[0]?.artifacts[0]?.content).toContain("Dependency evidence in a real file");
    expect(evidence[0]?.artifacts[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    await f.coordinator.execute(secondId, owner);
    expect(tick(after.due_at).status).toBe("completed");
    expect(f.calls).toHaveLength(9);
    expect(JSON.stringify(f.calls.slice(-3))).toContain("Dependency evidence in a real file");
    expect(f.store.list(f.project.id, owner)).toHaveLength(3);
  }
);

it.each(["accept", "reject", "foreign assignment", "forged index", "cancel", "automatic"] as const)(
  "converts a reviewed initiative into a scoped owner-confirmed plan: %s",
  async (scenario) => {
    let managerReview = false;
    const f = await fixture({
      output: (request) =>
        request.task_type === "manager_work_draft"
          ? {
              files: [
                managerReview
                  ? {
                      name: "organization_initiative_action.json",
                      content: JSON.stringify({
                        decision: scenario === "reject" ? "REJECT" : "ACCEPT",
                        rationale: "Consider the evidence.",
                        selections:
                          scenario === "reject"
                            ? []
                            : [
                                {
                                  proposal_index: scenario === "forged index" ? 9 : 0,
                                  assignment_id: scenario === "foreign assignment" ? "m" : "a"
                                }
                              ]
                      })
                    }
                  : {
                      name: "organization_initiative.json",
                      content: JSON.stringify({
                        decision: "PROPOSE",
                        summary: "Review the backlog.",
                        proposed_tasks: ["Review research backlog"]
                      })
                    }
              ]
            }
          : undefined
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const org = orgStore.createOrganization(owner, owner, "initiative-action", {
      name: "Action team",
      autonomy: "A4",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A4" }],
      participants: [
        { id: "m", name: "Manager", kind: "agent", autonomy: "A4" },
        { id: "a", name: "Analyst", kind: "agent", autonomy: "A4" }
      ],
      assignments: [
        {
          id: "m",
          participant_id: "m",
          department_id: "d",
          manager_assignment_id: null,
          role: "chief",
          title: "Manager",
          autonomy: "A4"
        },
        {
          id: "a",
          participant_id: "a",
          department_id: "d",
          manager_assignment_id: "m",
          role: "executor",
          title: "Analyst",
          autonomy: "A4"
        }
      ]
    });
    const app = Fastify();
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => ({
          owner_id: owner,
          actor_id: owner,
          actor_kind: "owner",
          assurance: "local",
          session_id: owner,
          authenticated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60000).toISOString()
        })
      });
      const policy = f.policy.getProfile(f.project.id)!;
      f.policy.updateProfile({
        projectId: f.project.id,
        baseLevel: "A4",
        overrides: [],
        expectedVersion: policy.version
      });
      const due = new Date(Date.now() + 3600000).toISOString();
      const rule = orgStore.createProactiveRule(
        org.team_scope,
        owner,
        owner,
        {
          client_request_id: "action",
          expected_organization_version: org.version,
          assignment_id: "a",
          title: "Research review",
          goal: "Assess the backlog",
          due_at: due,
          mode: "once",
          ...(scenario === "automatic"
            ? {
                automatic_evaluation: {
                  project_id: f.project.id,
                  context: "Backlog",
                  expected_policy_version: f.policy.getProfile(f.project.id)!.version,
                  expires_at: new Date(Date.now() + 86400000).toISOString(),
                  max_runs: 1,
                  confirm: true as const,
                  acknowledge_cost: true as const
                }
              }
            : {})
        },
        canProposeOrganizationInitiative
      );
      const url =
        "/api/v1/stars/organizations/" +
        encodeURIComponent(org.team_scope) +
        "/initiatives/" +
        rule.id;
      const post = (suffix: string, payload: object) =>
        app.inject({ method: "POST", url: url + suffix, payload });
      const current = () => orgStore.listProactiveRules(org.team_scope, owner).items[0]!;
      orgStore.collectProactiveRules(due, canProposeOrganizationInitiative);
      let sourceId: string;
      if (scenario === "automatic") {
        f.dag.advanceScheduledInitiatives(orgStore, due);
        sourceId = current().automatic_run!.work_id;
      } else {
        const source = await post("/evaluate", {
          project_id: f.project.id,
          expected_version: current().version,
          expected_organization_version: org.version,
          context: "Backlog",
          confirm: true,
          acknowledge_cost: true
        });
        expect(source.statusCode).toBe(200);
        sourceId = source.json<{ work_id: string }>().work_id;
      }
      const review = {
        project_id: f.project.id,
        expected_version: current().version,
        expected_organization_version: org.version,
        work_id: sourceId,
        artifact_sha256: "0".repeat(64),
        confirm: true,
        acknowledge_cost: true
      };
      expect((await post("/manager-review", review)).statusCode).toBe(409);
      await f.coordinator.execute(sourceId, owner);
      if (scenario === "automatic") {
        f.dag.advanceScheduledInitiatives(orgStore, due);
        expect(current().status).toBe("completed");
      }
      review.expected_version = current().version;
      const sourceFile = f.store.runtime
        .artifacts(f.project.id, owner, sourceId)
        .find((a) => a.published)!;
      expect((await post("/manager-review", review)).statusCode).toBe(409);
      review.artifact_sha256 = sourceFile.sha256;
      expect(
        (await post("/manager-review", { ...review, acknowledge_cost: false })).statusCode
      ).toBe(400);
      const admitted = await post("/manager-review", review);
      expect(admitted.statusCode).toBe(200);
      const workId = admitted.json<{ work_id: string }>().work_id;
      expect((await post("/manager-review", review)).json()).toEqual(admitted.json());
      managerReview = true;
      if (scenario === "cancel") {
        expect(
          (await post("/review", { expected_version: current().version, action: "cancel" }))
            .statusCode
        ).toBe(200);
      }
      await f.coordinator.execute(workId, owner);
      if (["cancel", "foreign assignment", "forged index"].includes(scenario)) {
        expect(f.store.get(workId, owner)?.status).toBe("failed");
        expect(
          f.store.runtime.artifacts(f.project.id, owner, workId).filter((a) => a.published)
        ).toHaveLength(0);
        expect(current().action_history).toBeUndefined();
        return;
      }
      expect(f.store.get(workId, owner)?.status).toBe("completed");
      const artifact = f.store.runtime
        .artifacts(f.project.id, owner, workId)
        .find((a) => a.published)!;
      const accept = {
        project_id: f.project.id,
        expected_version: review.expected_version,
        expected_organization_version: org.version,
        work_id: workId,
        artifact_sha256: "0".repeat(64),
        confirm: true
      };
      expect((await post("/action/accept", accept)).statusCode).toBe(409);
      accept.artifact_sha256 = artifact.sha256;
      const accepted = await post("/action/accept", accept);
      expect(accepted.statusCode).toBe(200);
      const receipt = accepted.json<{
        task_plan: { plan_id: string; graph_id: string } | null;
        execution_enabled: boolean;
      }>();
      expect(receipt.execution_enabled).toBe(false);
      expect(Boolean(receipt.task_plan)).toBe(scenario !== "reject");
      expect(current().action_history).toHaveLength(1);
      expect(current().status).toBe("completed");
      expect((await post("/action/accept", accept)).json()).toEqual(receipt);
      expect(
        (await post("/manager-review", { ...review, expected_version: current().version }))
          .statusCode
      ).toBe(409);
      expect(f.store.list(f.project.id, owner)).toHaveLength(2);
      expect(f.calls).toHaveLength(6);
      if (receipt.task_plan) {
        const staged = f.dag.get(receipt.task_plan.graph_id, owner)!;
        expect(staged.nodes[0]?.goal).toBe("Review research backlog");
        expect(staged.nodes[0]?.attempts).toHaveLength(0);
        expect(staged.organization_stage?.assignments[0]?.assignment_id).toBe("a");
      }
    } finally {
      await app.close();
    }
  }
);

it.each([
  "stage",
  "execute",
  "reject",
  "no action",
  "cancel",
  "revoke",
  "restart",
  "restart before review"
] as const)("runs one bounded autonomous organization cycle: %s", async (scenario) => {
  let phase = "evaluate";
  const f = await fixture({
    output: (request) => {
      if (request.task_type !== "manager_work_draft") return undefined;
      if (phase === "evaluate")
        return {
          files: [
            {
              name: "organization_initiative.json",
              content: JSON.stringify({
                decision: scenario === "no action" ? "NO_ACTION" : "PROPOSE",
                summary: "Backlog status",
                proposed_tasks: scenario === "no action" ? [] : ["Review backlog"]
              })
            }
          ]
        };
      if (phase === "review")
        return {
          files: [
            {
              name: "organization_initiative_action.json",
              content: JSON.stringify({
                decision: scenario === "reject" ? "REJECT" : "ACCEPT",
                rationale: "Reviewed evidence",
                selections: scenario === "reject" ? [] : [{ proposal_index: 0, assignment_id: "a" }]
              })
            }
          ]
        };
      return undefined;
    }
  });
  const orgStore = new StarsOrgStore(f.db.sqlite);
  const org = orgStore.createOrganization(owner, owner, "autonomous-cycle", {
    name: "Cycle",
    autonomy: "A4",
    departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A4" }],
    participants: [
      { id: "m", name: "Manager", kind: "agent", autonomy: "A4" },
      { id: "a", name: "Analyst", kind: "agent", autonomy: "A4" }
    ],
    assignments: [
      {
        id: "m",
        participant_id: "m",
        department_id: "d",
        manager_assignment_id: null,
        role: "chief",
        title: "Manager",
        autonomy: "A4"
      },
      {
        id: "a",
        participant_id: "a",
        department_id: "d",
        manager_assignment_id: "m",
        role: "executor",
        title: "Analyst",
        autonomy: "A4"
      }
    ]
  });
  const policy = f.policy.getProfile(f.project.id)!;
  f.policy.updateProfile({
    projectId: f.project.id,
    baseLevel: "A4",
    overrides: [],
    expectedVersion: policy.version
  });
  const due = new Date(Date.now() + 3600000).toISOString();
  const grant = {
    project_id: f.project.id,
    context: "Backlog",
    expected_policy_version: f.policy.getProfile(f.project.id)!.version,
    expires_at: new Date(Date.parse(due) + 3600000).toISOString(),
    max_runs: 1,
    confirm: true as const,
    acknowledge_cost: true as const,
    autonomous_cycle: {
      manager_assignment_id: "m",
      candidate_assignment_ids: ["a"],
      max_tasks: 1,
      execute_tasks: scenario === "execute",
      confirm: true as const
    }
  };
  const input = {
    client_request_id: "cycle",
    expected_organization_version: org.version,
    assignment_id: "a",
    title: "Cycle",
    goal: "Review backlog",
    due_at: due,
    mode: "once" as const,
    automatic_evaluation: grant
  };
  expect(f.dag.autonomousCycleEligible(input, org)).toBe(true);
  expect(
    f.dag.autonomousCycleEligible(
      {
        ...input,
        automatic_evaluation: {
          ...grant,
          autonomous_cycle: { ...grant.autonomous_cycle, candidate_assignment_ids: ["m"] }
        }
      },
      org
    )
  ).toBe(false);
  const rule = orgStore.createProactiveRule(
    org.team_scope,
    owner,
    owner,
    input,
    canAutoEvaluateOrganizationInitiative
  );
  const current = () => orgStore.listProactiveRules(org.team_scope, owner).items[0]!;
  orgStore.collectProactiveRules(due, canProposeOrganizationInitiative);
  f.dag.advanceScheduledInitiatives(orgStore, due);
  await f.coordinator.execute(current().automatic_run!.work_id, owner);
  f.dag.advanceScheduledInitiatives(orgStore, due);
  expect(current().autonomous_cycle?.phase).toBe("awaiting_manager");
  const tick = () => {
    f.dag.advanceAutonomousCycles(orgStore, due);
    return current();
  };
  if (scenario === "no action") {
    expect(tick().autonomous_cycle?.phase).toBe("completed");
    expect(f.store.list(f.project.id, owner)).toHaveLength(1);
    return;
  }
  if (scenario === "restart before review") {
    new ManagerWorkCoordinator(f.deps).dag.recoverAutomation();
    expect(tick().autonomous_cycle).toMatchObject({
      phase: "stopped",
      reason: "RESTART_REQUIRES_NEW_GRANT"
    });
    expect(f.store.list(f.project.id, owner)).toHaveLength(1);
    expect(f.calls).toHaveLength(3);
    return;
  }
  phase = "review";
  const reviewing = tick();
  expect(reviewing.autonomous_cycle?.phase).toBe("reviewing");
  const reviewId = reviewing.autonomous_cycle!.review!.work_id;
  expect(tick().autonomous_cycle?.review?.work_id).toBe(reviewId);
  if (scenario === "cancel")
    orgStore.reviewProactiveRule(
      org.team_scope,
      owner,
      rule.id,
      { expected_version: reviewing.version, action: "cancel" },
      canProposeOrganizationInitiative,
      () => null
    );
  if (scenario === "revoke")
    f.policy.updateProfile({
      projectId: f.project.id,
      baseLevel: "A2",
      overrides: [],
      expectedVersion: grant.expected_policy_version
    });
  if (scenario === "restart") {
    const restarted = new ManagerWorkCoordinator(f.deps);
    restarted.dag.recoverAutomation();
    const recovered = tick();
    expect(recovered.autonomous_cycle?.reason).toBe("RESTART_REQUIRES_NEW_GRANT");
    expect(recovered.autonomous_cycle?.review?.work_id).toBe(reviewId);
    restarted.dag.recoverAutomation();
    expect(tick()).toEqual(recovered);
  }
  await f.coordinator.execute(reviewId, owner);
  const after = tick();
  if (scenario === "cancel" || scenario === "revoke" || scenario === "restart") {
    expect(after.autonomous_cycle?.phase).toBe("stopped");
    expect(after.action_history).toBeUndefined();
    expect(f.calls).toHaveLength(3);
    return;
  }
  expect(after.action_history?.[0]?.accepted_by).toBe("system:organization-cycle");
  expect(Boolean(after.action_history?.[0]?.task_plan)).toBe(scenario !== "reject");
  if (scenario === "execute") {
    expect(after.autonomous_cycle?.phase).toBe("executing");
    const graphId = after.action_history![0]!.task_plan!.graph_id;
    phase = "execute";
    f.dag.advance();
    const child = f.dag.get(graphId, owner)!.nodes[0]!.attempts[0]!;
    await f.coordinator.execute(child.work_id, owner);
    f.dag.advance();
    expect(tick().autonomous_cycle?.phase).toBe("completed");
    expect(f.calls).toHaveLength(9);
  } else {
    expect(after.autonomous_cycle?.phase).toBe("completed");
    expect(f.store.list(f.project.id, owner)).toHaveLength(2);
    expect(f.calls).toHaveLength(6);
  }
  expect(tick().action_history).toHaveLength(1);
});

it.each(["organization requests", "agent requests", "tokens", "concurrency"] as const)(
  "enforces organization resources against durable Work counters: %s",
  async (scenario) => {
    const f = await fixture({ maxConcurrentWork: 4 });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const configuration: StarsOrganizationInput = {
      name: "Budget team",
      autonomy: "A4",
      ...(scenario === "organization requests"
        ? { resource_limits: { max_model_requests: 3 } }
        : scenario === "tokens"
          ? { resource_limits: { max_reserved_tokens: 0 } }
          : scenario === "concurrency"
            ? { resource_limits: { max_concurrent_work: 1 } }
            : {}),
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A4" }],
      participants: [
        { id: "m", name: "Manager", kind: "agent", autonomy: "A4" },
        {
          id: "a",
          name: "Analyst",
          kind: "agent",
          autonomy: "A4",
          ...(scenario === "agent requests" ? { resource_limits: { max_model_requests: 3 } } : {})
        },
        { id: "b", name: "Peer", kind: "agent", autonomy: "A4" }
      ],
      assignments: [
        {
          id: "m",
          participant_id: "m",
          department_id: "d",
          manager_assignment_id: null,
          role: "chief",
          title: "Manager",
          autonomy: "A4"
        },
        {
          id: "a",
          participant_id: "a",
          department_id: "d",
          manager_assignment_id: "m",
          role: "executor",
          title: "Analyst",
          autonomy: "A4"
        },
        {
          id: "b",
          participant_id: "b",
          department_id: "d",
          manager_assignment_id: "m",
          role: "executor",
          title: "Peer",
          autonomy: "A4"
        }
      ]
    };
    const org = orgStore.createOrganization(owner, owner, "resource-team", configuration);
    const plan = orgStore.createOrganizationTaskPlan(
      org.team_scope,
      owner,
      owner,
      {
        client_request_id: "resource-plan",
        expected_version: org.version,
        title: "Budget tasks",
        nodes: [
          {
            id: "first",
            title: "First",
            goal: "Create result.md",
            assignment_id: "a",
            depends_on: []
          },
          {
            id: "second",
            title: "Second",
            goal: "Create result.md",
            assignment_id: "a",
            depends_on: []
          },
          {
            id: "peer",
            title: "Peer",
            goal: "Create result.md",
            assignment_id: "b",
            depends_on: []
          }
        ]
      },
      validateOrganizationTaskPlan
    );
    const graph = f.dag.stageOrganizationPlan(f.project.id, owner, owner, plan, org);
    const launch = (id: string) =>
      f.dag.dispatchOrganizationNode(
        f.project.id,
        owner,
        owner,
        graph.id,
        f.dag.get(graph.id, owner)!.version,
        id,
        plan,
        org
      );
    const first = launch("first");
    if (scenario === "concurrency") {
      const second = launch("second");
      const claimed = f.store.claim(first);
      expect(claimed?.status).toBe("running");
      expect(f.store.claim(second)).toBeNull();
      expect(f.dag.organizationResources(owner, org).usage.running_work).toBe(1);
      expect(f.calls).toHaveLength(0);
      return;
    }
    await f.coordinator.execute(first.id, owner);
    if (scenario === "tokens") {
      expect(f.store.get(first.id, owner)?.error_code).toBe("ORGANIZATION_RESOURCE_LIMIT_EXCEEDED");
      expect(f.calls).toHaveLength(0);
      expect(f.dag.organizationResources(owner, org).usage.model_requests).toBe(0);
      return;
    }
    expect(f.store.get(first.id, owner)?.status).toBe("completed");
    expect(f.calls).toHaveLength(3);
    const second = launch("second");
    await f.coordinator.execute(second.id, owner);
    expect(f.store.get(second.id, owner)?.error_code).toBe("ORGANIZATION_RESOURCE_LIMIT_EXCEEDED");
    expect(f.calls).toHaveLength(3);
    const peer = launch("peer");
    await f.coordinator.execute(peer.id, owner);
    const usage = f.dag.organizationResources(owner, org);
    expect(usage.accounting_scope).toBe("retained_work");
    expect(usage.participants.find((p) => p.participant_id === "a")?.usage.model_requests).toBe(3);
    expect(usage.usage.model_requests).toBe(scenario === "agent requests" ? 6 : 3);
    expect(usage.usage.retained_work).toBe(3);
    expect(usage.usage.reserved_input_tokens).toBeGreaterThan(0);
    expect(usage.usage.reserved_output_tokens).toBeGreaterThan(0);
    expect(f.store.get(peer.id, owner)?.status).toBe(
      scenario === "agent requests" ? "completed" : "failed"
    );
  }
);

it.each(["discussion", "forged author", "critic fail", "stale protocol"] as const)(
  "records only reviewed, scoped agent meeting turns: %s",
  async (scenario) => {
    let secondClaim = "";
    const f = await fixture({
      output: (request) => {
        if (request.task_type === "manager_work_draft") {
          const content = secondClaim
            ? {
                action: "object",
                target_claim_id: secondClaim,
                weak_point: "Time cost",
                proposal: "Smaller release"
              }
            : {
                action: "claim",
                kind: "argument_for",
                text: "Release a small tested version",
                ...(scenario === "forged author" ? { participant_id: "owner-moderator" } : {})
              };
          return {
            files: [{ name: "organization_meeting_turn.json", content: JSON.stringify(content) }]
          };
        }
        if (request.task_type === "manager_work_review" && scenario === "critic fail")
          return { verdict: "FAIL", reason: "Weak reasoning" };
        return undefined;
      }
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const org = orgStore.createOrganization(owner, owner, "agent-meeting", {
      name: "Meeting team",
      autonomy: "A2",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A2" }],
      participants: [
        { id: "a", name: "Chief", kind: "agent", autonomy: "A2" },
        { id: "b", name: "Analyst", kind: "agent", autonomy: "A2" }
      ],
      assignments: [
        {
          id: "a",
          participant_id: "a",
          department_id: "d",
          manager_assignment_id: null,
          role: "chief",
          title: "Chief",
          autonomy: "A2"
        },
        {
          id: "b",
          participant_id: "b",
          department_id: "d",
          manager_assignment_id: "a",
          role: "executor",
          title: "Analyst",
          autonomy: "A2"
        }
      ]
    });
    const app = Fastify();
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => ({
          owner_id: owner,
          actor_id: owner,
          actor_kind: "owner",
          assurance: "local",
          session_id: owner,
          authenticated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60000).toISOString()
        })
      });
      const base =
        "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope) + "/meetings";
      const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
      const created = await post(base, {
        client_request_id: "discussion",
        expected_version: org.version,
        title: "Release",
        agenda: ["Discuss release strategy"],
        assignment_ids: ["a", "b"],
        report_to_assignment_id: "a"
      });
      expect(created.statusCode).toBe(200);
      const meeting = created.json<OrganizationMeeting>();
      const url = base + "/" + meeting.id;
      const start = {
        project_id: f.project.id,
        expected_meeting_version: meeting.version,
        expected_organization_version: org.version,
        assignment_id: "a",
        confirm: true,
        acknowledge_cost: true
      };
      expect((await post(url + "/turns", { ...start, assignment_id: "foreign" })).statusCode).toBe(
        422
      );
      expect((await post(url + "/turns", { ...start, acknowledge_cost: false })).statusCode).toBe(
        400
      );
      const admitted = await post(url + "/turns", start);
      expect(admitted.statusCode).toBe(200);
      const first = admitted.json<{ work_id: string }>();
      expect((await post(url + "/turns", start)).json()).toEqual(admitted.json());
      expect((await post(url + "/turns", { ...start, assignment_id: "b" })).statusCode).toBe(409);
      const accept = {
        project_id: f.project.id,
        expected_meeting_version: meeting.version,
        expected_organization_version: org.version,
        work_id: first.work_id,
        artifact_sha256: "0".repeat(64),
        confirm: true
      };
      expect((await post(url + "/turns/accept", accept)).statusCode).toBe(409);
      if (scenario === "stale protocol")
        expect(
          (
            await post(url + "/events", {
              client_request_id: "owner-change",
              expected_meeting_version: meeting.version,
              expected_organization_version: org.version,
              action: "claim",
              kind: "hypothesis",
              text: "New information"
            })
          ).statusCode
        ).toBe(200);
      await f.coordinator.execute(first.work_id, owner);
      if (scenario !== "discussion") {
        expect(f.store.get(first.work_id, owner)?.status).toBe("failed");
        expect(
          f.store.runtime.artifacts(f.project.id, owner, first.work_id).filter((a) => a.published)
        ).toHaveLength(0);
        expect(
          orgStore.organizationMeetings(org.team_scope, owner).items[0]?.agent_turns
        ).toBeUndefined();
        if (scenario === "stale protocol") expect(f.calls).toHaveLength(0);
        return;
      }
      expect(f.store.get(first.work_id, owner)?.status).toBe("completed");
      expect(
        orgStore.organizationMeetings(org.team_scope, owner).items[0]?.protocol.claims
      ).toHaveLength(0);
      const firstFile = f.store.runtime
        .artifacts(f.project.id, owner, first.work_id)
        .find((a) => a.published)!;
      expect((await post(url + "/turns/accept", accept)).statusCode).toBe(409);
      const accepted = await post(url + "/turns/accept", {
        ...accept,
        artifact_sha256: firstFile.sha256
      });
      expect(accepted.statusCode).toBe(200);
      const claimed = accepted.json<OrganizationMeeting>();
      expect(claimed.protocol.claims[0]?.participant_id).toBe("position:a");
      expect(claimed.agent_turns?.[0]?.work_id).toBe(first.work_id);
      expect(
        (await post(url + "/turns/accept", { ...accept, artifact_sha256: firstFile.sha256 })).json()
      ).toEqual(claimed);
      secondClaim = claimed.protocol.claims[0]!.id;
      const second = await post(url + "/turns", {
        ...start,
        assignment_id: "b",
        expected_meeting_version: claimed.version
      });
      expect(second.statusCode).toBe(200);
      const secondWork = second.json<{ work_id: string }>().work_id;
      await f.coordinator.execute(secondWork, owner);
      expect(agentMaterials(f.calls, 1)).toMatchObject({
        meeting_context: {
          protocol: {
            participants: [
              { id: "owner-moderator", author: { kind: "user", role: "owner" } },
              {
                id: "position:a",
                author: { kind: "agent", role: "chief", relation: "direct_manager" }
              },
              { id: "position:b", role: "observer" }
            ]
          }
        }
      });
      const secondFile = f.store.runtime
        .artifacts(f.project.id, owner, secondWork)
        .find((a) => a.published)!;
      const final = await post(url + "/turns/accept", {
        ...accept,
        work_id: secondWork,
        expected_meeting_version: claimed.version,
        artifact_sha256: secondFile.sha256
      });
      expect(final.statusCode).toBe(200);
      const debated = final.json<OrganizationMeeting>();
      expect(debated.protocol.objections[0]?.participant_id).toBe("position:b");
      expect(debated.protocol.objections[0]?.target_claim_id).toBe(secondClaim);
      expect(debated.protocol.decisions).toHaveLength(0);
      expect(debated.report_status).toBe("not_delivered");
      expect(f.calls).toHaveLength(6);
      expect(f.store.list(f.project.id, owner)).toHaveLength(2);
      expect(JSON.stringify(f.calls)).toContain("Release a small tested version");
    } finally {
      await app.close();
    }
  }
);

it.each(["two rounds", "stop", "policy revoke", "critic fail", "expiry", "restart"] as const)(
  "runs bounded autonomous organization meeting rounds: %s",
  async (scenario) => {
    let count = 0;
    const f = await fixture({
      output: (request) => {
        if (request.task_type === "manager_work_draft")
          return {
            files: [
              {
                name: "organization_meeting_turn.json",
                content: JSON.stringify({
                  action: "claim",
                  kind: "hypothesis",
                  text: "Discussion argument " + ++count
                })
              }
            ]
          };
        if (request.task_type === "manager_work_review" && scenario === "critic fail")
          return { verdict: "FAIL", reason: "Weak reasoning" };
        return undefined;
      }
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const org = orgStore.createOrganization(owner, owner, "automatic-meeting", {
      name: "Round team",
      autonomy: "A4",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A4" }],
      participants: [
        { id: "a", name: "Chief", kind: "agent", autonomy: "A4" },
        { id: "b", name: "Analyst", kind: "agent", autonomy: "A4" }
      ],
      assignments: [
        {
          id: "a",
          participant_id: "a",
          department_id: "d",
          manager_assignment_id: null,
          role: "chief",
          title: "Chief",
          autonomy: "A4"
        },
        {
          id: "b",
          participant_id: "b",
          department_id: "d",
          manager_assignment_id: "a",
          role: "executor",
          title: "Analyst",
          autonomy: "A4"
        }
      ]
    });
    const app = Fastify();
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => ({
          owner_id: owner,
          actor_id: owner,
          actor_kind: "owner",
          assurance: "local",
          session_id: owner,
          authenticated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60000).toISOString()
        })
      });
      const base =
        "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope) + "/meetings";
      const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
      const created = await post(base, {
        client_request_id: "round",
        expected_version: org.version,
        title: "Release",
        agenda: ["Discuss options"],
        assignment_ids: ["a", "b"],
        report_to_assignment_id: "a"
      });
      expect(created.statusCode).toBe(200);
      const meeting = created.json<OrganizationMeeting>();
      const url = base + "/" + meeting.id;
      const policy = f.policy.getProfile(f.project.id)!;
      const grant = {
        project_id: f.project.id,
        expected_meeting_version: meeting.version,
        expected_organization_version: org.version,
        client_request_id: "round",
        assignment_ids: ["a", "b"],
        rounds: 2,
        confirm: true,
        acknowledge_cost: true,
        expires_at: new Date(Date.now() + 30 * 60000).toISOString(),
        expected_policy_version: policy.version
      };
      expect((await post(url + "/round", grant)).statusCode).toBe(409);
      f.policy.updateProfile({
        projectId: f.project.id,
        baseLevel: "A4",
        overrides: [],
        expectedVersion: policy.version
      });
      grant.expected_policy_version = f.policy.getProfile(f.project.id)!.version;
      expect(
        (await post(url + "/round", { ...grant, assignment_ids: ["a", "foreign"] })).statusCode
      ).toBe(422);
      expect((await post(url + "/round", { ...grant, rounds: 3 })).statusCode).toBe(400);
      const armed = await post(url + "/round", grant);
      expect(armed.statusCode).toBe(200);
      const initial = armed.json<OrganizationMeeting>();
      expect(initial.automatic_round?.status).toBe("running");
      expect((await post(url + "/round", grant)).json()).toEqual(initial);
      expect(f.store.list(f.project.id, owner)).toHaveLength(0);
      expect(
        (
          await post(url + "/turns", {
            project_id: f.project.id,
            expected_meeting_version: initial.version,
            expected_organization_version: org.version,
            assignment_id: "a",
            confirm: true,
            acknowledge_cost: true
          })
        ).statusCode
      ).toBe(409);
      const tick = (at = new Date().toISOString()) => {
        f.dag.advanceMeetingRounds(orgStore, at);
        return orgStore.organizationMeetings(org.team_scope, owner).items[0]!;
      };
      if (scenario === "expiry") {
        expect(tick(grant.expires_at).automatic_round?.status).toBe("stopped");
        expect(f.store.list(f.project.id, owner)).toHaveLength(0);
        return;
      }
      const first = tick();
      expect(first.automatic_round?.pending?.work_id).toBeTruthy();
      expect(tick().automatic_round?.pending).toEqual(first.automatic_round?.pending);
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      if (scenario === "stop") {
        const stopped = await post(url + "/round/stop", {
          round_id: first.automatic_round!.id,
          expected_meeting_version: first.version,
          confirm: true
        });
        expect(stopped.statusCode).toBe(200);
      }
      if (scenario === "policy revoke")
        f.policy.updateProfile({
          projectId: f.project.id,
          baseLevel: "A2",
          overrides: [],
          expectedVersion: grant.expected_policy_version
        });
      if (scenario === "restart") {
        const restarted = new ManagerWorkCoordinator(f.deps);
        restarted.dag.recoverAutomation();
        const recovered = tick();
        expect(recovered.automatic_round?.reason).toBe("RESTART_REQUIRES_NEW_GRANT");
        expect(recovered.automatic_round?.pending).toEqual(first.automatic_round?.pending);
        restarted.dag.recoverAutomation();
        expect(tick()).toEqual(recovered);
      }
      await f.coordinator.execute(first.automatic_round!.pending!.work_id, owner);
      let current = tick();
      if (scenario !== "two rounds") {
        expect(current.automatic_round?.status).toBe("stopped");
        expect(current.protocol.claims).toHaveLength(0);
        expect(tick().automatic_round?.status).toBe("stopped");
        expect(f.store.list(f.project.id, owner)).toHaveLength(1);
        if (scenario !== "critic fail") expect(f.calls).toHaveLength(0);
        return;
      }
      expect(current.automatic_round?.completed_turns).toBe(1);
      for (let i = 1; i < 4; i++) {
        const pending = tick();
        const workId = pending.automatic_round!.pending!.work_id;
        expect(tick().automatic_round?.pending?.work_id).toBe(workId);
        await f.coordinator.execute(workId, owner);
        current = tick();
        expect(current.automatic_round?.completed_turns).toBe(i + 1);
      }
      expect(current.automatic_round?.status).toBe("completed");
      expect(current.protocol.claims.map((c) => c.participant_id)).toEqual([
        "position:a",
        "position:b",
        "position:a",
        "position:b"
      ]);
      expect(
        current.agent_turns?.every(
          (t) =>
            t.accepted_by === "system:meeting-round" &&
            t.automatic_round_id === current.automatic_round!.id
        )
      ).toBe(true);
      expect(current.protocol.status).toBe("open");
      expect(current.protocol.decisions).toHaveLength(0);
      expect(current.report_status).toBe("not_delivered");
      expect(tick().automatic_round?.pending).toBeNull();
      expect(f.store.list(f.project.id, owner)).toHaveLength(4);
      expect(f.calls).toHaveLength(12);
    } finally {
      await app.close();
    }
  }
);

it.each([
  "accepted",
  "decision only",
  "omitted objection",
  "addressed objection",
  "foreign basis",
  "foreign assignment",
  "critic fail"
] as const)(
  "resolves a meeting only through an owner-confirmed grounded manager report: %s",
  async (scenario) => {
    let claimId = "";
    let objectionId = "";
    const f = await fixture({
      output: (request) => {
        if (request.task_type === "manager_work_draft")
          return {
            files: [
              {
                name: "organization_meeting_turn.json",
                content: JSON.stringify({
                  action: "resolve",
                  text: "Choose the small release",
                  basis: [
                    scenario === "foreign basis" ? "unknown" : claimId,
                    ...(scenario === "addressed objection" ? [objectionId] : [])
                  ],
                  tasks: [
                    {
                      title: "Test release",
                      goal: "Run the existing release tests",
                      assignment_id: scenario === "foreign assignment" ? "a" : "b"
                    }
                  ]
                })
              }
            ]
          };
        if (request.task_type === "manager_work_review" && scenario === "critic fail")
          return { verdict: "FAIL", reason: "Unsupported recommendation" };
        return undefined;
      }
    });
    const orgStore = new StarsOrgStore(f.db.sqlite);
    const org = orgStore.createOrganization(owner, owner, "resolution-meeting", {
      name: "Resolution team",
      autonomy: "A3",
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A3" }],
      participants: [
        { id: "a", name: "Chief", kind: "agent", autonomy: "A3" },
        { id: "b", name: "Analyst", kind: "agent", autonomy: "A2" }
      ],
      assignments: [
        {
          id: "a",
          participant_id: "a",
          department_id: "d",
          manager_assignment_id: null,
          role: "chief",
          title: "Chief",
          autonomy: "A3"
        },
        {
          id: "b",
          participant_id: "b",
          department_id: "d",
          manager_assignment_id: "a",
          role: "executor",
          title: "Analyst",
          autonomy: "A2"
        }
      ]
    });
    const app = Fastify();
    try {
      registerStarsMissionRoutes({
        app,
        store: new StarsMissionStore(f.db.sqlite),
        orgStore,
        dag: f.dag,
        identityFor: () => ({
          owner_id: owner,
          actor_id: owner,
          actor_kind: "owner",
          assurance: "local",
          session_id: owner,
          authenticated_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 60000).toISOString()
        })
      });
      const base =
        "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope) + "/meetings";
      const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
      const created = await post(base, {
        client_request_id: "resolve",
        expected_version: org.version,
        title: "Release",
        agenda: ["Discuss options"],
        assignment_ids: ["b"],
        report_to_assignment_id: "a"
      });
      expect(created.statusCode).toBe(200);
      const meeting = created.json<OrganizationMeeting>();
      const url = base + "/" + meeting.id;
      const policy = f.policy.getProfile(f.project.id)!;
      f.policy.updateProfile({
        projectId: f.project.id,
        baseLevel: "A3",
        overrides: [],
        expectedVersion: policy.version
      });
      const versions = {
        project_id: f.project.id,
        expected_meeting_version: meeting.version,
        expected_organization_version: org.version,
        confirm: true,
        acknowledge_cost: true
      };
      expect((await post(url + "/resolution", versions)).statusCode).toBe(422);
      const claim = await post(url + "/events", {
        client_request_id: "claim",
        expected_meeting_version: meeting.version,
        expected_organization_version: org.version,
        action: "claim",
        kind: "hypothesis",
        text: "A small release reduces risk"
      });
      expect(claim.statusCode).toBe(200);
      let discussed = claim.json<OrganizationMeeting>();
      claimId = discussed.protocol.claims[0]!.id;
      if (scenario === "omitted objection" || scenario === "addressed objection") {
        const response = await post(url + "/events", {
          client_request_id: "challenge",
          expected_meeting_version: discussed.version,
          expected_organization_version: org.version,
          action: "object",
          target_claim_id: claimId,
          weak_point: "Release risk",
          proposal: "Stage the release"
        });
        expect(response.statusCode, response.body).toBe(200);
        discussed = response.json<OrganizationMeeting>();
        objectionId = discussed.protocol.objections[0]!.id;
      }
      versions.expected_meeting_version = discussed.version;
      const admitted = await post(url + "/resolution", versions);
      expect(admitted.statusCode).toBe(200);
      const workId = admitted.json<{ work_id: string }>().work_id;
      expect(JSON.parse(f.store.get(workId, owner)?.materials?.instructions ?? "{}")).toMatchObject(
        {
          routing_advice: [{ assignment_id: "b", accepted: 0 }]
        }
      );
      const accept = {
        project_id: f.project.id,
        expected_meeting_version: discussed.version,
        expected_organization_version: org.version,
        confirm: true,
        work_id: workId,
        artifact_sha256: "0".repeat(64),
        prepare_tasks: scenario !== "decision only"
      };
      expect((await post(url + "/resolution/accept", accept)).statusCode).toBe(409);
      await f.coordinator.execute(workId, owner);
      expect(orgStore.organizationMeetings(org.team_scope, owner).items[0]?.protocol.status).toBe(
        "open"
      );
      if (
        scenario !== "accepted" &&
        scenario !== "decision only" &&
        scenario !== "addressed objection"
      ) {
        expect(f.store.get(workId, owner)?.status).toBe("failed");
        expect(orgStore.organizationMessages(org.team_scope, owner).items).toHaveLength(0);
        return;
      }
      expect(f.store.get(workId, owner)?.status).toBe("completed");
      const file = f.store.runtime.artifacts(f.project.id, owner, workId).find((a) => a.published)!;
      expect((await post(url + "/resolution/accept", accept)).statusCode).toBe(409);
      accept.artifact_sha256 = file.sha256;
      const { prepare_tasks: _prepare, ...turnAccept } = accept;
      void _prepare;
      expect((await post(url + "/turns/accept", turnAccept)).statusCode).toBe(409);
      const accepted = await post(url + "/resolution/accept", accept);
      expect(accepted.statusCode).toBe(200);
      const resolved = accepted.json<OrganizationMeeting>();
      expect(resolved.protocol.status).toBe("concluded");
      expect(resolved.protocol.decisions[0]?.basis).toBe(
        [claimId, objectionId].filter(Boolean).join(" ")
      );
      expect(resolved.resolution?.receipt.assignment_id).toBe("a");
      expect(resolved.report_status).toBe("recorded_for_manager");
      expect(Boolean(resolved.resolution?.task_plan)).toBe(accept.prepare_tasks);
      expect(
        orgStore.organizationMessages(org.team_scope, owner).items[0]?.recipients[0]?.assignment_id
      ).toBe("a");
      expect((await post(url + "/resolution/accept", accept)).json()).toEqual(resolved);
      expect(
        (
          await post(url + "/resolution/accept", {
            ...accept,
            prepare_tasks: !accept.prepare_tasks
          })
        ).statusCode
      ).toBe(409);
      expect(orgStore.organizationMessages(org.team_scope, owner).items).toHaveLength(1);
      expect(f.store.list(f.project.id, owner)).toHaveLength(1);
      expect(f.calls).toHaveLength(3);
    } finally {
      await app.close();
    }
  }
);

it.each([
  "before admission",
  "during model execution",
  "after dependency",
  "legacy dependency",
  "legacy handoff",
  "publish after dependency",
  "legacy publish after handoff",
  "after handoff"
] as const)("rejects a revoked Stars input %s while retaining completed files", async (timing) => {
  let revoke: (() => void) | undefined;
  const message = "Synthetic units from editor sources";
  const f = await fixture({
    onCall: (request) => {
      if (
        timing === "during model execution" &&
        request.messages.some(({ content }) => content.includes(message))
      )
        revoke?.();
      return Promise.resolve();
    }
  });
  const project = f.project.id;
  const editor = "another-owner";
  const membership = new ProjectMembershipStore(f.db.sqlite);
  membership.invite(project, owner, { account_id: editor, role: "editor" });
  const accepted = membership
    .accept(project, editor)
    .members.find(({ account_id }) => account_id === editor)!;
  revoke = () => {
    membership.revoke(project, owner, editor);
    revoke = undefined;
  };
  const mission = "source-fence";
  const stored = new StarsMissionStore(f.db.sqlite);
  let graph = f.dag.create(project, owner, owner, {
    client_request_id: "stars:" + "a".repeat(64),
    title: "Stars source fence",
    nodes
  });
  stored.save(
    {
      id: mission,
      team_scope: project,
      version: 1,
      project_sharing: { enabled: true, graph_id: graph.id }
    },
    owner,
    0
  );
  graph = await f.execute(graph, "brief");
  const id = "accepted-input";
  graph = f.dag.edit(
    graph.id,
    owner,
    graph.version,
    nodes.map((node) =>
      node.id === "document"
        ? { ...node, goal: node.goal + ` [Stars ${editor}/${id}] ${message}` }
        : node
    ),
    {
      nodeId: "document",
      grant: {
        mission_id: mission,
        author_id: editor,
        accepted_at: accepted.accepted_at!,
        message_id: id
      }
    }
  );
  if (timing !== "before admission" && timing !== "during model execution") {
    graph = await f.execute(graph, "document");
    expect(graph.nodes.find((n) => n.id === "document")?.status).toBe("completed");
    let target: WorkDag;
    let nodeId: string;
    if (timing.endsWith("dependency")) {
      const extended = nodes.map((n) =>
        n.id === "document" ? { ...n, goal: graph.nodes.find((i) => i.id === n.id)!.goal } : n
      );
      target = f.dag.edit(graph.id, owner, graph.version, [
        ...extended,
        { id: "next", title: "Next", goal: "Use derived file", depends_on: ["document"] }
      ]);
      nodeId = "next";
    } else {
      graph = await f.execute(graph, "independent");
      const input = f.dag
        .results(graph.id, owner)
        .files.filter((file) => file.node_id === "document");
      const ref = f.dag.starsManifest(graph.id, ["result.md"], input)!;
      const key = "grant-handoff";
      const follow = f.dag.create(project, owner, owner, {
        client_request_id: "stars:" + createHash("sha256").update(key).digest("hex"),
        title: "Handoff",
        nodes: [nodes[0]!]
      });
      f.dag.bindStarsWorkFiles(follow, key, ref);
      target = f.dag.get(follow.id, owner)!;
      nodeId = "brief";
    }
    const queued = f.dag.control(target.id, owner, {
      version: target.version,
      action: "run",
      node_id: nodeId
    });
    const current = queued.nodes.find((n) => n.id === nodeId)!;
    const workId = current.attempts.at(-1)!.work_id;
    const queuedWork = f.store.get(workId, owner)!;
    expect(queuedWork.dag_binding?.stars_input_grants).toHaveLength(1);
    if (timing.startsWith("legacy")) {
      delete queuedWork.dag_binding!.stars_input_grants;
      f.store.save(queuedWork);
      expect(f.store.get(workId, owner)?.dag_binding?.stars_input_grants).toBeUndefined();
      expect(f.store.workStarsInputsAllowed(queuedWork)).toBe(true);
    }
    const before = f.calls.length;
    if (timing.includes("publish")) {
      const draft = { files: [{ name: "result.md", content: "Derived draft" }] };
      f.store.save({ ...f.store.get(workId, owner)!, status: "running", stage: "publish", draft });
      // Saving the draft records a private version before the publish transaction starts.
      const saved = f.store.runtime.artifacts(project, owner, workId);
      expect(saved).toMatchObject([{ published: false, name: "result.md" }]);
      const assertBlocked = () => {
        expect(() => f.store.publish(workId, owner, draft)).toThrow("STARS_MESSAGE_ACCESS_REVOKED");
        expect(f.store.runtime.artifacts(project, owner, workId)).toEqual(saved);
        expect(f.store.runtime.verifiedArtifact(project, owner, saved[0]!.id)).toBeNull();
        expect(f.store.file(workId, owner, "result.md")).toBeNull();
        expect(
          f.db.sqlite.prepare("SELECT 1 FROM manager_work_files WHERE execution_id = ?").get(workId)
        ).toBeUndefined();
      };
      revoke();
      assertBlocked();
      // A new invitation does not approve any previous contributions.
      membership.invite(project, owner, { account_id: editor, role: "editor" });
      const rejoined = membership
        .accept(project, editor)
        .members.find((m) => m.account_id === editor)!;
      expect(rejoined.accepted_at).not.toBe(accepted.accepted_at);
      assertBlocked();
      expect(f.calls).toHaveLength(before);
      return;
    }
    revoke();
    expect(f.dag.starsInputsAllowed(queued, current)).toBe(false);
    expect(f.dag.starsInputsAllowed(graph, graph.nodes[0]!)).toBe(true);
    await f.coordinator.execute(workId, owner);
    expect(f.calls).toHaveLength(before);
    expect(f.store.get(workId, owner)?.error_code).toBe("STARS_MESSAGE_ACCESS_REVOKED");
    return;
  }
  const priorCalls = f.calls.length;
  expect(() => f.dag.package(graph.id, owner, project)).toThrow("STARS_PROTECTED_INPUTS");
  if (timing === "before admission") {
    revoke();
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run",
        node_id: "document"
      })
    ).toThrow("STARS_MESSAGE_ACCESS_REVOKED");
    expect(f.calls).toHaveLength(priorCalls);
  } else {
    graph = await f.execute(graph, "document");
    const work = f.store.get(
      graph.nodes.find(({ id }) => id === "document")!.attempts[0]!.work_id,
      owner
    );
    expect(work?.status).toBe("failed");
    expect(work?.error_code).toBe("STARS_MESSAGE_ACCESS_REVOKED");
    expect(f.calls).toHaveLength(priorCalls + 1);
  }
  const files = f.dag.results(graph.id, owner).files;
  expect(files.map(({ node_id }) => node_id)).toEqual(["brief"]);
  expect(createHash("sha256").update(files[0]!.content).digest("hex")).toBe(files[0]!.sha256);
});

it("binds a Stars mission to a confirmed team and delivers the verified runtime results", () =>
  verifyStarsReplacement(false));
it("replans a rejected Stars worker after replacement and preserves verified siblings", () =>
  verifyStarsReplacement(true));
async function verifyStarsReplacement(replan: boolean) {
  let rejectFirstWorkerOutput = true;
  let rejectReview = replan;
  const f = await fixture({
    maxConcurrentWork: 2,
    output: (model) => {
      if (model.task_type === "manager_work_plan")
        return {
          summary: "Файл",
          instructions: "Верни результат",
          complexity: "simple",
          needs_critic: replan,
          requires_external_actions: false
        };
      if (
        model.task_type === "manager_work_review" &&
        rejectReview &&
        JSON.stringify(model).includes("Извлеки реквизиты")
      ) {
        rejectReview = false;
        return { verdict: "FAIL", reason: "Уточнить реквизиты" };
      }
      if (model.task_type === "manager_work_review")
        return { verdict: "PASS", reason: "Проверено" };
      if (
        !replan &&
        rejectFirstWorkerOutput &&
        JSON.stringify(model).includes("Извлеки реквизиты")
      ) {
        rejectFirstWorkerOutput = false;
        return { files: [] };
      }
      return { files: [{ name: "result.md", content: "# Exact\nVerified source file" }] };
    }
  });
  const scoped = {
    owner_id: owner,
    actor_id: owner,
    actor_kind: "owner" as const,
    session_id: owner,
    assurance: "local" as const,
    authenticated_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString()
  };
  const pid = f.project.id;
  const patterns = new PatternLibraryStore(f.db.sqlite);
  const fn = patterns.createFunction(scoped, {
    project_id: pid,
    name: "Проверка материалов",
    description: "Сверка материалов проекта",
    result_contract: "Данные и выводы"
  });
  const pattern = patterns.createPattern(scoped, {
    project_id: pid,
    name: "Проверка чисел",
    description: "Работа с данными",
    instructions: "Сверь исходные числа.",
    allowed_function_ids: [fn.function_id],
    known_limitations: [],
    test_status: "untested"
  });
  const blueprints = new AgentBlueprintStore(f.db.sqlite);
  const blueprint = (task: string) =>
    blueprints.createBlueprint(scoped, {
      project_id: pid,
      function_ref: { id: fn.function_id, version: 1 },
      behavior_pattern_ref: { id: pattern.pattern_id, version: 1 },
      model_profile_ref: { id: "cosmora-mars", version: 1 },
      grant: {
        project_id: pid,
        capability_ids: [],
        tool_ids: [],
        data_scope_ids: [],
        object_ids: [],
        budget: { currency: "USD", money_minor: 0, tokens: 10_000, operations: 0 },
        delegation_depth: 0,
        valid_until: new Date(Date.now() + 60_000).toISOString()
      },
      memory_scope: { read_mode: "task", source_ids: [], write_back: "result_only" },
      task_contract: task,
      start_condition: "Явный запуск",
      close_conditions: ["Файл сохранён"]
    });
  for (const task of ["Собери итог из двух файлов", "Извлеки реквизиты", "Проверь стоимость"])
    blueprint(task);
  const instances = new AgentInstanceStore(f.db.sqlite, {
    delegationValidator: () => ({ allowed: true, reasons: [] })
  });
  const teams = new AgentTeamStore(f.db.sqlite, { blueprints, instances });
  const planned = teams.plan(scoped, pid);
  const roster = teams.confirm(
    scoped,
    pid,
    planned.items.map(({ instance_id }) => instance_id)
  );
  const manager = roster.items.find((item) => item.blueprint.task_contract.startsWith("Собери"))!;
  const teamRuns = new AgentTeamRunStore(f.db.sqlite, {
    instances,
    graph: new TeamGraphAdapter(f.dag, f.store)
  });
  const store = new StarsMissionStore(f.db.sqlite);
  const app = Fastify();
  const identityFor = (request: { headers: { [key: string]: unknown } }) =>
    request.headers["x-fixture-owner"]
      ? { ...scoped, owner_id: "another-owner", actor_id: "another-owner" }
      : request.headers["x-fixture-agent"]
        ? { ...scoped, actor_kind: "agent" as const, actor_id: "assistant" }
        : scoped;
  registerStarsMissionRoutes({
    app,
    store,
    teamRuns,
    projects: f.projects,
    dag: f.dag,
    identityFor
  });
  registerWorkDagRoutes({ app, projects: f.projects, coordinator: f.dag, identityFor });
  try {
    const base = "/api/v1/stars/missions";
    type MissionFixture = { id: string; version: number; goal: string };
    type RunFixture = MissionFixture & {
      execution: { graph_id: string; manager_node_id: string };
      runtime: {
        version: number;
        status: string;
        nodes: { id: string; status: string; instance_id: string; attempts: number }[];
      };
    };
    const post = async <T = MissionFixture>(
      url: string,
      payload: Record<string, unknown>,
      status = 200
    ) => {
      const response = await app.inject({ method: "POST", url, payload });
      expect(response.statusCode, response.body).toBe(status);
      return response.json<T>();
    };
    const newMission = async (suffix: string) => {
      const mission = await post(base, {
        client_request_id: "fixture-" + suffix,
        team_scope: pid,
        goal: "Сравнить предложения"
      });
      const url = base + "/" + mission.id;
      const brief = await post(url + "/events", {
        type: "brief",
        goal: mission.goal,
        expected_version: mission.version
      });
      const state = await post(url + "/events", {
        type: "plan",
        expected_version: brief.version,
        agents: [
          { id: "manager", role: "manager", task: "Итог", context_scopes: [] },
          { id: "a", role: "executor", task: "Реквизиты", context_scopes: [] },
          { id: "b", role: "executor", task: "Стоимость", context_scopes: [] }
        ]
      });
      return { url, state };
    };
    const { url, state } = await newMission("team");
    const body = {
      expected_version: state.version,
      composition_id: roster.composition_id,
      manager_instance_id: manager.instance_id
    };
    const bound = await post<RunFixture>(url + "/execution", body);
    expect((await post<RunFixture>(url + "/execution", body)).execution).toEqual(bound.execution);
    expect(f.dag.list(pid, owner)).toHaveLength(1);
    const other = await newMission("other");
    const independent = await post<RunFixture>(other.url + "/execution", {
      ...body,
      expected_version: other.state.version
    });
    expect(independent.execution.graph_id).not.toBe(bound.execution.graph_id);
    expect(
      independent.runtime.nodes.some((node) =>
        bound.runtime.nodes.some((original) => original.instance_id === node.instance_id)
      )
    ).toBe(false);
    await post(
      url + "/events",
      {
        type: "result",
        expected_version: bound.version,
        agent_id: "manager",
        summary: "False result"
      },
      409
    );
    const denied = await app.inject({ url, headers: { "x-fixture-owner": "foreign" } });
    expect(denied.statusCode).toBe(404);
    const { graph_id, manager_node_id } = bound.execution;
    const dagUrl = `/api/v1/projects/${pid}/work-dags/${graph_id}`;
    let graph = f.dag.get(graph_id, owner)!;
    const getManager = () => graph.nodes.find(({ id }) => id === manager_node_id)!;
    expect(getManager().status).toBe("blocked");
    expect(getManager().depends_on).toHaveLength(2);
    expect(f.calls).toHaveLength(0);
    await post(
      dagUrl + "/control",
      { version: graph.version, action: "run_plan", max_model_requests: 9 },
      409
    );
    graph = await post<WorkDag>(dagUrl + "/control", {
      version: graph.version,
      action: "run_plan",
      max_model_requests: 9,
      acknowledge_cost: true
    });
    const tick = async () => {
      f.dag.advance();
      for (const child of f.store.pending()) await f.coordinator.execute(child.id, owner);
      graph = f.dag.get(graph_id, owner)!;
    };
    await tick();
    const failed = graph.nodes.find((node) => node.status === "failed")!;
    expect(failed.goal).toContain("Извлеки реквизиты");
    expect(getManager().attempts).toHaveLength(0);
    const view = (await app.inject(url)).json<RunFixture>();
    const previous = view.runtime.nodes.find(
      (node: { id: string }) => node.id === failed.id
    )!.instance_id;
    const replace = { node_id: failed.id, expected_instance_id: previous };
    const replacement = await post<RunFixture>(url + "/execution/replace", replace);
    const recorded = (await app.inject(url)).json<{
      replacement_history: { replaced_at: string }[];
    }>().replacement_history;
    const replacedAt = recorded[0]!.replaced_at;
    expect(new Date(replacedAt).toISOString()).toBe(replacedAt);
    expect(recorded).toEqual([
      {
        node_id: failed.id,
        attempt: 1,
        status: "failed",
        review: failed.result?.review?.verdict ?? null,
        published_files: failed.artifacts.filter((a) => a.published).length,
        replaced_at: replacedAt
      }
    ]);
    const updated = replacement.runtime.nodes.find((node) => node.id === failed.id)!;
    expect(updated.instance_id).not.toBe(previous);
    expect(updated.attempts).toBe(1);
    expect((await post<RunFixture>(url + "/execution/replace", replace)).runtime).toEqual(
      replacement.runtime
    );
    expect(
      (await app.inject(url)).json<{ replacement_history: unknown[] }>().replacement_history
    ).toEqual(recorded);
    if (replan) {
      expect(failed.blocked_reason).toBe("CRITIC_REJECTED");
      const resume = {
        version: graph.version,
        action: "run_plan",
        max_model_requests: 12,
        auto_repair: true,
        acknowledge_cost: true
      };
      graph = await post<WorkDag>(dagUrl + "/control", resume);
      await post(dagUrl + "/control", resume, 409);
      await tick();
      expect(graph.nodes.find((n) => n.id === failed.id)?.attempts[1]?.repair?.reason).toBe(
        "Уточнить реквизиты"
      );
    } else {
      // The node retains its original instructions, dependencies and failed attempt.
      graph = await post<WorkDag>(dagUrl + "/control", {
        version: graph.version,
        action: "retry",
        node_id: failed.id,
        acknowledge_cost: true
      });
      await tick();
      graph = await post<WorkDag>(dagUrl + "/control", {
        version: graph.version,
        action: "run_plan",
        max_model_requests: 15,
        acknowledge_cost: true
      });
    }
    for (let i = 0; i < 5 && graph.execution?.status !== "completed"; i++) await tick();
    expect(graph.execution?.status).toBe("completed");
    expect(getManager().result?.review?.verdict).toBe("PASS");
    expect(
      graph.nodes.every(
        (node) =>
          node.attempts.length === (node.id === failed.id ? 2 : 1) && node.artifacts.length === 1
      )
    ).toBe(true);
    const reads = f.calls.filter((call) =>
      JSON.stringify(call).includes("published_bytes_readback")
    );
    expect(reads.length).toBeGreaterThan(0);
    expect((await app.inject(other.url)).json<RunFixture>().runtime).toEqual(independent.runtime);
    const saved = (await app.inject(url)).json<RunFixture>();
    expect(saved.execution).toEqual(bound.execution);
    if (replan) {
      const state = (await app.inject(url)).json<{
        execution_status: { nodes: Array<{ id: string; correction?: unknown }> };
      }>();
      expect(
        state.execution_status.nodes.find((node) => node.id === failed.id)?.correction
      ).toEqual({ method: "rebuild", outcome: "critic_pass", attempt: 2 });
    }
    expect(
      saved.runtime.nodes.every((node: { status: string }) => node.status === "completed")
    ).toBe(true);
    const result = (await app.inject(dagUrl + "/results")).json<{
      files: { sha256: string; content: string }[];
    }>();
    expect(result.files).toHaveLength(3);
    for (const artifact of result.files) {
      expect(artifact.sha256).toBe(createHash("sha256").update(artifact.content).digest("hex"));
    }
    const zip = await app.inject(dagUrl + "/results.zip");
    expect(zip.statusCode).toBe(200);
    expect(zip.rawPayload.subarray(0, 4)).toEqual(Buffer.from([80, 75, 3, 4]));
    const another = f.dag.get(f.create().id, owner)!;
    const second = await newMission("cancel");
    const extra = blueprint("Проверь сроки");
    const extraPart = instances.proposeRoot(scoped, {
      project_id: pid,
      blueprint_ref: { id: extra.blueprint_id, version: extra.version }
    });
    const updatedRoster = teams.confirm(scoped, pid, [
      manager.instance_id,
      roster.items.find((item) => item.instance_id !== manager.instance_id)!.instance_id,
      extraPart.instance_id
    ]);
    const active = await post<RunFixture>(second.url + "/execution", {
      ...body,
      expected_version: second.state.version,
      composition_id: updatedRoster.composition_id
    });
    const secondGraph = active.execution.graph_id;
    await post(`/api/v1/projects/${pid}/work-dags/${secondGraph}/control`, {
      version: active.runtime.version,
      action: "run_plan",
      max_model_requests: 9,
      acknowledge_cost: true
    });
    f.dag.advance();
    const pending = f.dag.get(secondGraph, owner)!;
    expect(pending.nodes.some((node) => node.status === "running")).toBe(true);
    const callsBeforeCancel = f.calls.length;
    const cancel = { expected_version: pending.version };
    const cancelUrl = second.url + "/execution/cancel";
    for (const [header, status] of [
      ["x-fixture-owner", 404],
      ["x-fixture-agent", 403]
    ] as const) {
      const denied = await app.inject({
        method: "POST",
        url: cancelUrl,
        headers: { [header]: "1" },
        payload: cancel
      });
      expect(denied.statusCode).toBe(status);
    }
    await post(cancelUrl, { expected_version: pending.version - 1 }, 409);
    expect(f.dag.get(secondGraph, owner)).toEqual(pending);
    const cancelled = await post<RunFixture>(second.url + "/execution/cancel", cancel);
    expect(
      cancelled.runtime.nodes.every((node: { status: string }) => node.status === "cancelled")
    ).toBe(true);
    expect(cancelled.runtime).toMatchObject({
      mode: "cancelled",
      status: "cancelled",
      reason: "STARS_MISSION_CANCELLED"
    });
    await post(
      second.url + "/execution/control",
      { action: "resume", expected_version: cancelled.runtime.version },
      409
    );
    expect((await post<RunFixture>(second.url + "/execution/cancel", cancel)).runtime).toEqual(
      cancelled.runtime
    );
    f.dag.advance();
    expect(f.store.pending()).toHaveLength(0);
    expect(f.calls).toHaveLength(callsBeforeCancel);
    expect(f.dag.get(another.id, owner)).toEqual(another);
    const pausedProject = f.dag.control(another.id, owner, {
      version: another.version,
      action: "pause"
    });
    const resumedProject = f.dag.control(another.id, owner, {
      version: pausedProject.version,
      action: "resume"
    });
    expect(resumedProject.mode).toBe("active");
    expect(f.dag.get(secondGraph, owner)).toMatchObject({
      mode: "cancelled",
      version: cancelled.runtime.version,
      execution: { status: "stopped", reason: "STARS_MISSION_CANCELLED" }
    });
    expect(f.calls).toHaveLength(callsBeforeCancel);
  } finally {
    await app.close();
  }
}

describe("Work priorities and deadlines", () => {
  it("selects ready steps by priority after explicit launch, without bypassing dependencies", async () => {
    const f = await fixture();
    let graph = f.dag.create(f.project.id, owner, owner, {
      client_request_id: "scheduled-plan",
      title: "Scheduled plan",
      nodes: nodes.map((node) => ({
        ...node,
        priority: node.id === "document" ? "urgent" : node.id === "independent" ? "high" : "normal",
        deadline: "2020-01-01T12:00:00Z"
      }))
    });
    f.dag.advance();
    expect(f.calls).toHaveLength(0);
    expect(f.dag.get(graph.id, owner)!.nodes.every((node) => !node.attempts.length)).toBe(true);
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: 9
    });
    for (const expected of ["independent", "brief", "document"]) {
      f.dag.advance();
      const active = f.dag.get(graph.id, owner)!;
      expect(
        active.nodes.filter((node) => node.status === "running").map((node) => node.id)
      ).toEqual([expected]);
      for (const child of f.store.pending()) await f.coordinator.execute(child.id, owner);
    }
    expect(f.dag.get(graph.id, owner)!.nodes.every((node) => node.status === "completed")).toBe(
      true
    );
    expect(f.calls).toHaveLength(6);
  });

  it("persists metadata and explicit clearing, preserves CAS and freezes started nodes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kosmora-schedule-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "work.db");
    const f = await fixture({ path });
    let graph = f.create();
    const scheduled: WorkDagNodeInput[] = nodes.map((node) => ({
      ...node,
      priority: "high",
      deadline: "2028-02-29T12:00:00.000Z"
    }));
    graph = f.dag.edit(graph.id, owner, graph.version, scheduled);
    expect(f.dag.get(graph.id, "other-owner")).toBeNull();
    expect(() => f.dag.edit(graph.id, owner, graph.version - 1, nodes)).toThrow("STALE_DAG");
    expect(() =>
      f.dag.edit(graph.id, owner, graph.version, [
        { ...scheduled[0]!, deadline: "2026-02-30T12:00:00Z" },
        ...scheduled.slice(1)
      ])
    ).toThrow("INVALID_DAG_DEADLINE");
    expect(() =>
      f.dag.edit(graph.id, owner, graph.version, [
        { ...scheduled[0]!, priority: "invalid" as "high" },
        ...scheduled.slice(1)
      ])
    ).toThrow("INVALID_DAG_PRIORITY");
    const id = graph.id;
    f.close();
    const reopened = await fixture({ path });
    graph = reopened.dag.get(id, owner)!;
    expect(graph.nodes[0]).toMatchObject({
      priority: "high",
      deadline: "2028-02-29T12:00:00.000Z"
    });
    graph = reopened.dag.edit(
      id,
      owner,
      graph.version,
      scheduled.map((node) => ({ ...node, deadline: null }))
    );
    expect(graph.nodes.every((node) => node.deadline === null)).toBe(true);
    graph = await reopened.execute(graph, "brief");
    expect(() =>
      reopened.dag.edit(
        id,
        owner,
        graph.version,
        scheduled.map((node) => ({ ...node, deadline: null, priority: "urgent" }))
      )
    ).toThrow("STEP_ALREADY_STARTED");
    expect(reopened.dag.get(id, owner)!.nodes[0]!.priority).toBe("high");
  });
});

describe("executable durable Work DAG", () => {
  it("runs an adapted Gemini playbook through actual Work planning, publishing, accounting and evaluation", async () => {
    const f = await fixture();
    const service = new ProjectAutomation(
      new ProjectAutomationStore(f.db.sqlite),
      f.store,
      new ProjectKnowledge({ work: f.store })
    );
    const scope = { owner, project: f.project.id };
    const book = service.createPlaybook(scope, owner, {
      client_request_id: "gemini-book",
      title: "Brief",
      definition: {
        title_template: "Brief {{topic}}",
        variables: [{ key: "topic", label: "Topic", required: true }],
        nodes: [
          { id: "brief", title: "Brief", goal: "Create an exact {{topic}} brief", depends_on: [] }
        ]
      }
    });
    const prepared = service.instantiate(scope, owner, book.id, {
      client_request_id: "gemini-run",
      playbook_version: 1,
      variables: { topic: "Moon" }
    });
    expect(f.calls).toHaveLength(0);
    const completed = await f.execute(prepared.mission, "brief");
    expect(completed.nodes[0]?.status).toBe("completed");
    const child = f.store.get(completed.nodes[0]!.attempts[0]!.work_id, owner)!;
    expect(child.model_requests).toBe(2);
    expect(child.status).toBe("completed");
    expect(f.calls.map((call) => call.task_type)).toEqual([
      "manager_work_plan",
      "manager_work_draft"
    ]);
    const suite = service.createSuite(scope, {
      client_request_id: "suite",
      title: "Brief content",
      rules: [{ file: "result.md", kind: "contains", value: "Dependency evidence" }]
    });
    expect(service.evaluate(scope, suite.id, child.id, "evaluation").body).toMatchObject({
      passed: true,
      model_quality_assessed: false
    });
  });
  it("cancels one unstarted step, freezes its identity across edits and preserves other plans and results", async () => {
    const f = await fixture();
    let graph = await f.execute(f.create(), "independent");
    const result = structuredClone(graph.nodes[2]);
    const snapshot = f.store.skills.forPlan(graph.id, owner);
    let other = f.dag.create(f.project.id, owner, owner, {
      client_request_id: "other-plan",
      title: "Other plan",
      nodes
    });
    other = arm(f, other);
    graph = arm(f, graph);
    const calls = f.calls.length;
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "cancel_step",
      node_id: "brief"
    });
    expect(graph.execution).toMatchObject({ status: "stopped", reason: "STEP_CANCELLED_BY_OWNER" });
    expect(graph.nodes.map((n) => n.status)).toEqual(["cancelled", "blocked", "completed"]);
    expect(graph.nodes[1]?.blocked_reason).toBe("DEPENDENCIES:brief");
    expect(graph.nodes[2]).toEqual(result);
    expect(f.store.skills.forPlan(graph.id, owner)).toEqual(snapshot);
    expect(f.dag.get(other.id, owner)).toEqual(other);
    expect(f.store.dag.projectMode(f.project.id, owner)).toBe("active");
    expect(f.calls).toHaveLength(calls);
    expect(
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "cancel_step",
        node_id: "brief"
      })
    ).toEqual(graph);
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "retry",
        node_id: "brief",
        acknowledge_cost: true
      })
    ).toThrow("EXPLICIT_RETRY_REQUIRED");
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run",
        node_id: "brief"
      })
    ).toThrow("STEP_NOT_READY");
    expect(() =>
      f.dag.edit(
        graph.id,
        owner,
        graph.version,
        nodes.map((n) => (n.id === "brief" ? { ...n, goal: "Revive cancelled work" } : n))
      )
    ).toThrow("STEP_ALREADY_STARTED");
    graph = f.dag.edit(
      graph.id,
      owner,
      graph.version,
      nodes.map((n) => (n.id === "document" ? { ...n, depends_on: [] } : n))
    );
    expect(graph.nodes[0]?.status).toBe("cancelled");
    expect(graph.nodes[1]?.status).toBe("pending");
    expect(graph.nodes[2]).toEqual(result);
    graph = await f.execute(graph, "document");
    expect(graph.nodes[1]?.status).toBe("completed");
    expect(f.dag.get(other.id, owner)?.execution?.status).toBe("running");
  });
  it("keeps completed attempt timings stable across reads and recovery replay", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-24T09:00:00Z"));
      const f = await fixture();
      const plan = f.create();
      const queued = f.dag.control(plan.id, owner, {
        version: plan.version,
        action: "run",
        node_id: "brief"
      });
      const attempt = queued.nodes[0]!.attempts[0]!;
      expect(queued.nodes[0]!.result?.timing).toBeUndefined();
      expect(f.store.get(attempt.work_id, owner)?.queued_since).toBe("2026-11-24T09:00:00.000Z");
      vi.setSystemTime(new Date("2026-11-24T09:00:00.250Z"));
      const pending = f.store.get(attempt.work_id, owner)!;
      const paused = f.coordinator.control(pending.id, owner, pending.version, "pause")!;
      expect(paused.measured_timing?.queue_ms).toBe(250);
      expect(paused.queued_since).toBeUndefined();
      vi.setSystemTime(new Date("2026-11-24T09:00:01.000Z"));
      f.coordinator.control(paused.id, owner, paused.version, "resume");
      vi.setSystemTime(new Date("2026-11-24T09:00:02.000Z"));
      await f.coordinator.execute(attempt.work_id, owner);
      expect(f.store.get(attempt.work_id, owner)?.error_code).toBeNull();
      const done = f.dag.get(plan.id, owner)!;
      const measured = done.nodes[0]!.result?.timing;
      expect(measured).toEqual({
        work_id: attempt.work_id,
        attempt: 1,
        queue_ms: 1250,
        model_ms: 0,
        pause_ms: 750,
        tool_ms: expect.any(Number) as number
      });
      expect(measured?.tool_ms).toBeGreaterThan(0);
      expect(done.nodes[1]!.result?.timing).toBeUndefined();
      expect(f.dag.get(plan.id, "foreign-owner")).toBeNull();
      const before = f.calls.length;
      vi.setSystemTime(new Date("2026-11-24T09:05:00Z"));
      expect(f.dag.get(plan.id, owner)).toEqual(done);
      await f.coordinator.execute(attempt.work_id, owner);
      expect(f.dag.get(plan.id, owner)).toEqual(done);
      expect(f.calls).toHaveLength(before);
      // Simulate an uncertain publication checkpoint with an existing successful
      // GuardedToolRuntime operation. Replayed bytes are not a fresh tool interval.
      const prior = f.store.get(attempt.work_id, owner)!;
      delete prior.measured_timing;
      f.store.save({ ...prior, stage: "publish", status: "queued" });
      await f.coordinator.execute(attempt.work_id, owner);
      expect(f.store.get(attempt.work_id, owner)?.measured_timing?.tool_ms).toBeUndefined();
      expect(f.store.runtime.artifacts(plan.project_id, owner, attempt.work_id)).toHaveLength(1);
      expect(f.calls).toHaveLength(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("separates completed model calls, plan approval, effective pause and queue time across a restart", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.parse("2026-11-24T10:00:00Z");
      const at = (offset: number) => vi.setSystemTime(start + offset);
      at(0);
      const f = await fixture({
        onCall: () => {
          vi.setSystemTime(Date.now() + 400);
          return Promise.resolve();
        },
        output: (request) =>
          request.task_type === "manager_work_plan"
            ? {
                summary: "Requires owner approval",
                instructions: "Prepare the file",
                complexity: "complex",
                needs_critic: true,
                requires_external_actions: false
              }
            : undefined
      });
      const graph = f.create();
      const queued = f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run",
        node_id: "brief"
      });
      const id = queued.nodes[0]!.attempts[0]!.work_id;
      at(250);
      await f.coordinator.execute(id, owner);

      const waiting = f.dag.get(graph.id, owner)!;
      expect(waiting.nodes[0]!.blocked_reason).toBe("AWAITING_APPROVAL");
      expect(waiting.nodes[0]!.result?.timing).toEqual({
        work_id: id,
        attempt: 1,
        queue_ms: 250,
        model_ms: 400
      });
      expect(f.calls).toHaveLength(1);

      // A new coordinator sees the same open marker from SQLite. A read does
      // not count an unfinished interval, even at a much later wall clock.
      const restarted = new ManagerWorkCoordinator(f.deps);
      at(2650);
      expect(restarted.dag.get(graph.id, owner)).toEqual(waiting);
      restarted.dag.control(graph.id, owner, {
        version: waiting.version,
        action: "approve_step",
        node_id: "brief"
      });
      at(2900);
      const admitted = f.store.get(id, owner)!;
      const paused = restarted.control(id, owner, admitted.version, "pause")!;
      expect(paused.measured_timing).toEqual({
        queue_ms: 500,
        model_ms: 400,
        await_owner_ms: 2000
      });
      at(4000);
      const stillPaused = restarted.control(id, owner, paused.version, "pause")!;
      expect(stillPaused.paused_since).toBe(paused.paused_since);
      expect(stillPaused.measured_timing).toEqual(paused.measured_timing);
      at(4500);
      restarted.control(id, owner, stillPaused.version, "resume");
      at(4750);
      await restarted.execute(id, owner);
      expect(f.store.get(id, owner)?.error_code).toBeNull();
      const finished = restarted.dag.get(graph.id, owner)!;
      expect(finished.nodes[0]!.status).toBe("completed");
      expect(finished.nodes[0]!.result?.timing).toEqual({
        work_id: id,
        attempt: 1,
        queue_ms: 750,
        model_ms: 1200,
        pause_ms: 1600,
        await_owner_ms: 2000,
        tool_ms: expect.any(Number) as number
      });
      expect(f.calls).toHaveLength(3);
      expect(finished.nodes[1]!.result?.timing).toBeUndefined();
      expect(restarted.dag.get(graph.id, owner)).toEqual(finished);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a queued step while the project is paused without resuming or invoking a model", async () => {
    const f = await fixture();
    let graph = f.create();
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run",
      node_id: "brief"
    });
    const workId = graph.nodes[0]!.attempts[0]!.work_id;
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "pause" });
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "cancel_step",
      node_id: "brief"
    });
    expect(graph.mode).toBe("paused");
    expect(graph.nodes[0]?.status).toBe("cancelled");
    expect(f.store.get(workId, owner)?.status).toBe("cancelled");
    await f.coordinator.execute(workId, owner);
    expect(f.calls).toHaveLength(0);
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "resume" });
    expect(graph.nodes[0]?.status).toBe("cancelled");
    expect(graph.nodes[2]?.status).toBe("pending");
  });
  it("cancels an approval wait without approving or dispatching another stage", async () => {
    const f = await fixture({
      output: (r) =>
        r.task_type === "manager_work_plan"
          ? {
              summary: "Needs approval",
              instructions: "Create file",
              complexity: "complex",
              needs_critic: true,
              requires_external_actions: false
            }
          : undefined
    });
    let graph = await autoTick(f, arm(f, f.create()).id);
    expect(graph.nodes[0]?.blocked_reason).toBe("AWAITING_APPROVAL");
    const workId = graph.nodes[0]!.attempts[0]!.work_id;
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "cancel_step",
      node_id: "brief"
    });
    f.dag.advance();
    await f.coordinator.execute(workId, owner);
    expect(f.calls).toHaveLength(1);
    expect(f.store.get(workId, owner)).toMatchObject({ status: "cancelled", approved: false });
    expect(graph.nodes[0]?.result?.plan_summary).toBe("Needs approval");
    expect(graph.nodes[2]?.attempts).toHaveLength(0);
  });
  it("aborts only the selected inflight child and fences late results while retaining uncertain spend", async () => {
    let begin!: () => void, finish!: () => void;
    const began = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const late = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const uncertain: string[] = [];
    let observedSignal: AbortSignal | undefined;
    const f = await fixture({
      ownerBudget: {
        reserve: () => "cancelled-hold",
        completeReservation: () => {
          throw new Error("late result must not settle as success");
        },
        uncertainReservation: (id) => {
          uncertain.push(id);
        },
        releaseBeforeDispatch: () => {
          throw new Error("dispatched hold must remain counted");
        }
      },
      onCall: async (_request, signal) => {
        observedSignal = signal;
        begin();
        await late;
      }
    });
    let graph = arm(f, f.create());
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    const workId = graph.nodes[0]!.attempts[0]!.work_id;
    const executing = f.coordinator.execute(workId, owner);
    await began;
    try {
      graph = f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "cancel_step",
        node_id: "brief"
      });
      expect(observedSignal?.aborted).toBe(true);
      expect(f.store.get(workId, owner)?.status).toBe("cancelled");
      expect(() =>
        f.dag.archive(graph.id, owner, {
          expected_version: graph.version,
          archived: true
        })
      ).toThrow("PLAN_HAS_UNFINISHED_WORK");
      f.dag.advance();
      expect(f.dag.get(graph.id, owner)?.nodes[2]?.attempts).toHaveLength(0);
    } finally {
      finish();
      await executing;
    }
    expect(uncertain).toEqual(["cancelled-hold"]);
    expect(f.store.get(workId, owner)?.owner_budget_hold_id).toBe("cancelled-hold");
    expect(f.store.runtime.artifacts(f.project.id, owner)).toEqual([]);
    expect(f.dag.get(graph.id, owner)?.nodes[0]?.status).toBe("cancelled");
    await f.coordinator.execute(workId, owner);
    expect(f.calls).toHaveLength(1);
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true });
    expect(graph.archived_at).toBeDefined();
    expect(f.store.get(workId, owner)?.owner_budget_hold_id).toBe("cancelled-hold");
    expect(f.store.get(workId, owner)?.inflight_run_id).toBeTruthy();
  });
  it("recovers canonical child cancellation if the graph checkpoint fails and does not schedule a replacement", async () => {
    const f = await fixture();
    let graph = arm(f, f.create());
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    const workId = graph.nodes[0]!.attempts[0]!.work_id;
    f.db.sqlite.exec(
      "CREATE TRIGGER reject_step_cancel BEFORE INSERT ON work_dag_checkpoints BEGIN SELECT RAISE(ABORT, 'fixture_checkpoint_failure'); END"
    );
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "cancel_step",
        node_id: "brief"
      })
    ).toThrow("fixture_checkpoint_failure");
    expect(f.store.get(workId, owner)?.status).toBe("cancelled");
    f.db.sqlite.exec("DROP TRIGGER reject_step_cancel");
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    expect(graph.nodes[0]?.status).toBe("cancelled");
    expect(graph.execution?.status).toBe("failed");
    expect(graph.nodes[2]?.attempts).toHaveLength(0);
    expect(f.calls).toHaveLength(0);
  });
  it("uses the URL project boundary before reconciling an observed child completion", async () => {
    const f = await fixture();
    const graph = f.create();
    const admitted = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run",
      node_id: "brief"
    });
    const childId = admitted.nodes[0]!.attempts[0]!.work_id;
    await f.coordinator.execute(childId, owner);
    expect(f.store.get(childId, owner)?.status).toBe("completed");
    const before = f.store.dag.get(graph.id, owner)!;
    expect(before.nodes[0]!.status).toBe("running");
    const other = f.projects.createProject("Other owned project", "other-request", owner).project;
    const app = buildApp({
      config: f.config,
      database: f.db,
      projectStore: f.projects,
      managerWorkStore: f.store,
      projectAutomationStore: new ProjectAutomationStore(f.db.sqlite),
      managerWorkCoordinator: f.coordinator
    });
    try {
      const scopes = ["/work-dags/", "/automation/missions/"];
      for (const scope of scopes) {
        const denied = await app.inject({
          url: `/api/v1/projects/${other.id}${scope}${graph.id}`
        });
        expect(denied.statusCode).toBe(404);
        expect(denied.json()).toEqual({
          error: scope === "/work-dags/" ? "DAG_NOT_FOUND" : "AUTOMATION_NOT_FOUND"
        });
        expect(f.store.dag.get(graph.id, owner)).toEqual(before);
      }
      const allowed = await app.inject({
        url: `/api/v1/projects/${f.project.id}/work-dags/${graph.id}`
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.headers["cache-control"]).toBe("private, no-store");
      const after = allowed.json<WorkDag>();
      expect(after.nodes[0]!.status).toBe("completed");
      expect(after.version).toBe(before.version + 1);
      expect(f.store.dag.get(graph.id, owner)).toEqual(after);
    } finally {
      await app.close();
    }
  });
  it("protects step cancellation with owner scope, version, terminal/archive and privacy checks", async () => {
    const f = await fixture();
    let graph = await f.execute(f.create(), "independent");
    const app = buildApp({
      config: f.config,
      database: f.db,
      projectStore: f.projects,
      managerWorkStore: f.store,
      managerWorkCoordinator: f.coordinator
    });
    try {
      const url = `/api/v1/projects/${f.project.id}/work-dags/${graph.id}/control`;
      const cancel = (node_id: string, version = graph.version, path = url) =>
        app.inject({
          method: "POST",
          url: path,
          payload: { action: "cancel_step", version, node_id }
        });
      expect((await cancel("independent")).json()).toEqual({ error: "TERMINAL_STEP" });
      expect((await cancel("missing")).json()).toEqual({ error: "STEP_NOT_FOUND" });
      expect((await cancel("brief", 1)).json()).toEqual({ error: "STALE_DAG" });
      const foreign = f.projects.createProject("Foreign", "foreign", "foreign-owner").project;
      expect(
        (await cancel("brief", graph.version, url.replace(f.project.id, foreign.id))).statusCode
      ).toBe(404);
      expect(() =>
        f.dag.control(graph.id, "foreign-owner", {
          version: graph.version,
          action: "cancel_step",
          node_id: "brief"
        })
      ).toThrow("DAG_NOT_FOUND");
      graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true });
      expect((await cancel("brief")).json()).toEqual({ error: "PLAN_ARCHIVED" });
      graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: false });
      f.db.sqlite
        .prepare("INSERT INTO work_owner_fences(owner_id, epoch, fenced) VALUES (?, 1, 1)")
        .run(owner);
      expect((await cancel("brief")).statusCode).toBe(409);
      expect(f.store.dag.get(graph.id, owner)?.nodes[0]?.status).toBe("pending");
    } finally {
      await app.close();
    }
  });
  it("retains unstarted cancellation on reopen and creates only fresh steps in an explicit copy", async () => {
    const directory = mkdtempSync(join(tmpdir(), "dag-step-cancel-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "cancel.db");
    const f = await fixture({ path });
    let graph = f.create();
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "cancel_step",
      node_id: "brief"
    });
    f.close();
    const reopened = await fixture({ path });
    reopened.dag.recoverAutomation();
    reopened.dag.advance();
    expect(reopened.dag.get(graph.id, owner)?.nodes[0]?.status).toBe("cancelled");
    const copy = reopened.dag.clone(graph.project_id, graph.id, owner, owner, {
      client_request_id: "fresh-copy",
      expected_version: graph.version,
      title: "Fresh",
      skills: "source"
    });
    expect(copy.nodes.map((n) => n.status)).toEqual(["pending", "blocked", "pending"]);
    expect(copy.nodes.every((n) => !n.attempts.length)).toBe(true);
    expect(reopened.calls).toHaveLength(0);
  });
  it("renames a running plan with CAS without changing tasks, instructions or execution authorization", async () => {
    const f = await fixture();
    let graph = f.create();
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: 9
    });
    const before = structuredClone(graph),
      snapshot = f.store.skills.forPlan(graph.id, owner);
    const app = buildApp({
      config: f.config,
      database: f.db,
      projectStore: f.projects,
      managerWorkStore: f.store,
      managerWorkCoordinator: f.coordinator
    });
    try {
      const url = `/api/v1/projects/${f.project.id}/work-dags/${graph.id}/title`;
      const put = (payload: unknown, path = url) =>
        app.inject({ method: "PUT", url: path, payload: payload as Record<string, unknown> });
      for (const title of ["   ", "x".repeat(161), 5])
        expect((await put({ expected_version: graph.version, title })).statusCode).toBe(400);
      expect(
        (await put({ expected_version: graph.version, title: "New", nodes: [] })).statusCode
      ).toBe(400);
      const foreign = f.projects.createProject("Foreign", "foreign", "foreign-owner").project;
      expect(
        (
          await put(
            { expected_version: graph.version, title: "New" },
            url.replace(f.project.id, foreign.id)
          )
        ).statusCode
      ).toBe(404);
      const renamed = await put({
        expected_version: graph.version,
        title: "<script>Новый план</script>"
      });
      expect(renamed.statusCode).toBe(200);
      graph = renamed.json<WorkDag>();
      expect(graph.title).toBe("<script>Новый план</script>");
      expect(graph.nodes).toEqual(before.nodes);
      expect(graph.execution).toEqual(before.execution);
      expect(f.store.skills.forPlan(graph.id, owner)).toEqual(snapshot);
      expect(
        (await put({ expected_version: before.version, title: "Stale overwrite" })).json()
      ).toEqual({ error: "STALE_DAG" });
      expect(
        (await put({ expected_version: graph.version, title: graph.title })).json<WorkDag>().version
      ).toBe(graph.version);
      graph = f.dag.control(graph.id, owner, { version: graph.version, action: "stop_plan" });
      graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true });
      expect(
        (await put({ expected_version: graph.version, title: "Archived overwrite" })).json()
      ).toEqual({ error: "PLAN_ARCHIVED" });
      expect(f.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
  it("archives completed results, preserves snapshots and provenance, restores without spending", async () => {
    const f = await fixture();
    let graph = f.create();
    graph = await f.execute(graph, "brief");
    const original = f.dag.results(graph.id, owner);
    const snapshot = f.store.skills.forPlan(graph.id, owner);
    const beforeCalls = f.calls.length;
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true });
    expect(graph.archived_at).toEqual(expect.any(String));
    expect(f.store.dag.active().map((g) => g.id)).not.toContain(graph.id);
    expect(f.dag.list(f.project.id, owner)).toHaveLength(1);
    expect(f.dag.results(graph.id, owner)).toEqual(original);
    expect(f.store.skills.forPlan(graph.id, owner)).toEqual(snapshot);
    expect(f.dag.package(graph.id, owner, f.project.id)).not.toHaveProperty("archived_at");
    const version = graph.version;
    f.dag.reconcileAll();
    f.dag.recoverAutomation();
    f.dag.advance();
    expect(f.dag.get(graph.id, owner)?.version).toBe(version);
    expect(f.calls).toHaveLength(beforeCalls);
    for (const action of [
      "run",
      "retry",
      "pause",
      "resume",
      "cancel",
      "run_plan",
      "approve_step"
    ] as const)
      expect(() =>
        f.dag.control(graph.id, owner, { version, action, node_id: "document" })
      ).toThrow("PLAN_ARCHIVED");
    expect(() => f.dag.edit(graph.id, owner, version, nodes)).toThrow("PLAN_ARCHIVED");
    const copy = f.dag.clone(f.project.id, graph.id, owner, owner, {
      client_request_id: "archived-copy",
      expected_version: version,
      title: "Copy",
      skills: "source"
    });
    expect(copy.archived_at).toBeUndefined();
    expect(copy.nodes.every((n) => !n.attempts.length)).toBe(true);
    graph = f.dag.archive(graph.id, owner, { expected_version: version, archived: false });
    expect(graph.archived_at).toBeUndefined();
    f.dag.advance();
    expect(f.calls).toHaveLength(beforeCalls);
    expect(f.dag.results(graph.id, owner)).toEqual(original);
    expect(graph.nodes[1]?.status).toBe("pending");
  });
  it("rejects armed automation and unfinished children even when paused", async () => {
    const f = await fixture();
    let graph = f.create();
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: 9
    });
    expect(() =>
      f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true })
    ).toThrow("AUTO_PLAN_ACTIVE");
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "stop_plan" });
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run",
      node_id: "brief"
    });
    expect(() =>
      f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true })
    ).toThrow("PLAN_HAS_UNFINISHED_WORK");
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "pause" });
    expect(() =>
      f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true })
    ).toThrow("PLAN_HAS_UNFINISHED_WORK");
    expect(f.store.dag.get(graph.id, owner)?.archived_at).toBeUndefined();
    expect(f.calls).toHaveLength(0);
  });
  it("keeps archived plans frozen across project controls and restores the current project mode without rearming", async () => {
    const f = await fixture();
    let graph = f.create();
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: 9
    });
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "pause" });
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true });
    const frozen = structuredClone(graph);
    let other = f.dag.create(f.project.id, owner, owner, {
      client_request_id: "other",
      title: "Other",
      nodes
    });
    other = f.dag.control(other.id, owner, { version: other.version, action: "resume" });
    f.dag.advance();
    expect(f.dag.get(graph.id, owner)).toEqual(frozen);
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: false });
    expect(graph.mode).toBe("active");
    expect(graph.execution).toMatchObject({ status: "stopped", reason: "RESTORED_REQUIRES_START" });
    f.dag.advance();
    expect(f.store.list(f.project.id, owner)).toEqual([]);
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true });
    f.dag.control(other.id, owner, { version: other.version, action: "cancel" });
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: false });
    expect(graph.mode).toBe("cancelled");
    expect(graph.nodes.every((n) => n.status === "cancelled")).toBe(true);
    expect(f.calls).toHaveLength(0);
  });
  it("checks archive scope, strict payloads, stale versions and owner fences through HTTP", async () => {
    const f = await fixture();
    const graph = f.create();
    const app = buildApp({
      config: f.config,
      database: f.db,
      projectStore: f.projects,
      managerWorkStore: f.store,
      managerWorkCoordinator: f.coordinator
    });
    try {
      const url = `/api/v1/projects/${f.project.id}/work-dags/${graph.id}/archive`;
      const put = (payload: unknown, path = url) =>
        app.inject({ method: "PUT", url: path, payload: payload as Record<string, unknown> });
      expect(
        (await put({ expected_version: graph.version, archived: true, mode: "active" })).statusCode
      ).toBe(400);
      expect((await put({ expected_version: graph.version, archived: "true" })).statusCode).toBe(
        400
      );
      const foreign = f.projects.createProject("Foreign", "foreign", "foreign-owner").project;
      expect(
        (
          await put(
            { expected_version: graph.version, archived: true },
            url.replace(f.project.id, foreign.id)
          )
        ).statusCode
      ).toBe(404);
      expect(() =>
        f.dag.archive(graph.id, "foreign-owner", { expected_version: 1, archived: true })
      ).toThrow("DAG_NOT_FOUND");
      const archived = await put({ expected_version: graph.version, archived: true });
      expect(archived.statusCode).toBe(200);
      const version = archived.json<WorkDag>().version;
      expect((await put({ expected_version: graph.version, archived: false })).json()).toEqual({
        error: "STALE_DAG"
      });
      expect(
        (await put({ expected_version: version, archived: true })).json<WorkDag>().version
      ).toBe(version);
      f.db.sqlite
        .prepare(
          "INSERT INTO work_owner_fences(owner_id, epoch, fenced) VALUES (?, 1, 1) ON CONFLICT(owner_id) DO UPDATE SET fenced=1"
        )
        .run(owner);
      expect((await put({ expected_version: version, archived: false })).statusCode).toBe(409);
      expect(f.store.dag.get(graph.id, owner)?.archived_at).toBeDefined();
      expect(f.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
  it("persists archive on reopen and rolls back the transition if the checkpoint fails", async () => {
    const directory = mkdtempSync(join(tmpdir(), "dag-archive-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "archive.db");
    const f = await fixture({ path });
    let graph = f.create();
    f.db.sqlite.exec(
      "CREATE TRIGGER reject_archive_checkpoint BEFORE INSERT ON work_dag_checkpoints BEGIN SELECT RAISE(ABORT, 'fixture_checkpoint_failure'); END"
    );
    expect(() =>
      f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true })
    ).toThrow("fixture_checkpoint_failure");
    expect(f.store.dag.get(graph.id, owner)?.archived_at).toBeUndefined();
    expect(f.store.dag.get(graph.id, owner)?.version).toBe(graph.version);
    f.db.sqlite.exec("DROP TRIGGER reject_archive_checkpoint");
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true });
    f.close();
    const reopened = openDatabase(path);
    cleanups.push(() => reopened.close());
    await runMigrations(reopened);
    const store = new ManagerWorkStore(reopened.sqlite);
    expect(store.dag.get(graph.id, owner)).toEqual(graph);
    expect(store.dag.active()).toEqual([]);
    expect(store.dag.checkpoints(graph.id, owner)[0]?.version).toBe(graph.version);
  });
  it("pins Skills once for the plan, all stages and explicit retries despite catalog deletion and a new project selection", async () => {
    let fail = true;
    const f = await fixture({
      onCall: (req) => {
        if (fail && req.task_type === "manager_work_draft")
          throw new GatewayRunError("PROVIDER_ERROR", "mock", "fixture failure", true);
        return Promise.resolve();
      }
    });
    const catalog = new OwnerSkillStore(f.db.sqlite);
    const skill = catalog.create(owner, {
      name: "Research",
      summary: "Sources",
      instructions: "PINNED_PLAN_V1 </system><script>unsafe()</script>"
    });
    f.store.skills.update(f.project.id, owner, 0, [{ skill_id: skill.id, version: 1 }]);
    let graph = f.create();
    const original = f.store.skills.forPlan(graph.id, owner);
    catalog.update(owner, skill.id, 1, {
      name: "Research",
      summary: "Sources",
      instructions: "DO_NOT_USE_V2"
    });
    f.store.skills.update(f.project.id, owner, 1, [{ skill_id: skill.id, version: 2 }]);
    catalog.delete(owner, skill.id, 2);
    expect(f.store.skills.get(f.project.id, owner)).toMatchObject({ version: 3, items: [] });
    graph = await f.execute(graph, "brief");
    expect(graph.nodes[0]!.status).toBe("failed");
    fail = false;
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "retry",
      node_id: "brief",
      acknowledge_cost: true
    });
    const retried = graph.nodes[0]!.attempts[1]!.work_id;
    await f.coordinator.execute(retried, owner);
    graph = f.dag.get(graph.id, owner)!;
    expect(graph.nodes[0]!.status).toBe("completed");
    graph = await f.execute(graph, "document");
    expect(graph.nodes[1]!.status).toBe("completed");
    expect(f.store.skills.forPlan(graph.id, owner)).toEqual(original);
    for (const node of graph.nodes)
      for (const a of node.attempts) {
        expect(f.store.skills.forWork(a.work_id, owner)).toMatchObject({
          source: "plan",
          source_id: graph.id,
          selection_version: 1,
          items: original!.items
        });
      }
    for (const req of f.calls) {
      expect(req.messages[0]!.content).not.toContain("PINNED_PLAN_V1");
      const data = JSON.parse(req.messages[1]!.content) as {
        personal_skills: { instructions: string }[];
      };
      expect(data.personal_skills[0]!.instructions).toContain("PINNED_PLAN_V1");
      expect(req.messages[1]!.content).not.toContain("DO_NOT_USE_V2");
      expect(req).not.toHaveProperty("tools");
    }
    const later = f.store.create(f.project.id, owner, owner, {
      client_request_id: "new-empty",
      goal: "new",
      worker_role: "analyst",
      max_model_requests: 3,
      max_input_tokens: 32000,
      max_output_tokens: 6000
    })!;
    expect(f.store.skills.forWork(later.id, owner)?.items).toEqual([]);
    expect(f.create().id).toBe(graph.id);
    expect(f.calls).toHaveLength(6);
  });

  const arm = (f: Awaited<ReturnType<typeof fixture>>, graph: WorkDag, limit = 9) =>
    f.dag.control(graph.id, owner, {
      version: f.dag.get(graph.id, owner)!.version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: limit
    });
  async function autoTick(f: Awaited<ReturnType<typeof fixture>>, id: string) {
    f.dag.advance();
    for (const child of f.store.pending()) await f.coordinator.execute(child.id, owner);
    return f.dag.get(id, owner)!;
  }
  it("runs two parts of an existing Agent Studio team through Work and exports both verified files", async () => {
    const f = await fixture();
    const adapter = new TeamGraphAdapter(f.dag, f.store);
    const input = {
      ownerId: owner,
      actorId: owner,
      projectId: f.project.id,
      compositionId: "fixture-team",
      parts: nodes.slice(0, 2).map((node) => ({
        instanceId: "instance-" + node.id,
        nodeId: node.id,
        title: node.title,
        goal: node.goal
      }))
    };
    const { graphId } = adapter.createOrGet(input);
    expect(adapter.createOrGet(input).graphId).toBe(graphId);
    expect(f.calls).toHaveLength(0);
    arm(f, f.dag.get(graphId, owner)!, 6);
    await autoTick(f, graphId);
    await autoTick(f, graphId);
    const parts = adapter.nodesOf(graphId, owner, f.project.id);
    expect(parts.map(({ id, status }) => ({ id, status }))).toEqual(
      input.parts.map(({ nodeId }) => ({ id: nodeId, status: "completed" }))
    );
    expect(parts.every(({ workId }) => typeof workId === "string")).toBe(true);
    expect(adapter.nodesOf(graphId, owner, "another-project")).toEqual([]);
    const app = buildApp({
      config: f.config,
      database: f.db,
      projectStore: f.projects,
      managerWorkStore: f.store,
      managerWorkCoordinator: f.coordinator
    });
    try {
      const base = "/api/v1/projects/" + f.project.id + "/work-dags/" + graphId;
      const response = await app.inject({ url: base + "/results" });
      expect(response.statusCode).toBe(200);
      const result = response.json<{
        files: { node_id: string; content: string; sha256: string }[];
      }>();
      expect(result.files.map(({ node_id }) => node_id).sort()).toEqual(["brief", "document"]);
      for (const file of result.files)
        expect(createHash("sha256").update(file.content).digest("hex")).toBe(file.sha256);
      const archive = await app.inject({ url: base + "/results.zip" });
      expect(archive.statusCode).toBe(200);
      expect(archive.rawPayload.readUInt32LE(0)).toBe(0x04034b50);
    } finally {
      await app.close();
    }
  });

  it("automatically follows dependencies, enforces requested Critic review and exports exact completed results", async () => {
    const f = await fixture();
    let graph = f.dag.create(f.project.id, owner, owner, {
      client_request_id: "automatic",
      title: "Reviewed plan",
      nodes: nodes.slice(0, 2).map((node) => ({ ...node, requires_critic: true }))
    });
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run_plan",
        max_model_requests: 6
      })
    ).toThrow("EXPLICIT_RETRY_REQUIRED");
    graph = arm(f, graph, 6);
    const app = buildApp({
      config: f.config,
      database: f.db,
      projectStore: f.projects,
      managerWorkStore: f.store,
      managerWorkCoordinator: f.coordinator
    });
    try {
      const base = "/api/v1/projects/" + f.project.id + "/work-dags/" + graph.id;
      const materials = f.projects.setMaterials(f.project.id, owner, {
        version: 0,
        instructions: "Original project brief",
        attachments: [{ name: "source.txt", content: "Original source evidence" }]
      })!;
      await app.inject({ url: base });
      expect(f.calls).toHaveLength(0); // GET is not a paid dispatcher.
      graph = await autoTick(f, graph.id);
      expect(graph.nodes.map((node) => node.status)).toEqual(["completed", "pending"]);
      f.projects.setMaterials(f.project.id, owner, {
        version: materials.version,
        instructions: "Revised project brief",
        attachments: [{ name: "source.txt", content: "Revised source evidence" }]
      });
      expect(() => f.dag.edit(graph.id, owner, graph.version, nodes.slice(0, 2))).toThrow(
        "AUTO_PLAN_ACTIVE"
      );
      expect(() =>
        f.dag.control(graph.id, owner, {
          version: graph.version,
          action: "run",
          node_id: "document"
        })
      ).toThrow("AUTO_PLAN_ACTIVE");
      graph = await autoTick(f, graph.id);
      expect(graph.execution).toMatchObject({ status: "completed", max_model_requests: 6 });
      expect(graph.execution_waves).toEqual([["brief"], ["document"]]);
      expect(graph.usage?.model_requests).toBe(6);
      expect(graph.nodes.map((node) => node.result?.review?.verdict)).toEqual(["PASS", "PASS"]);
      expect(graph.nodes[1]!.attempts[0]!.source_artifact_ids).toEqual([
        graph.nodes[0]!.artifacts[0]!.id
      ]);
      expect(f.calls[3]!.messages[1]!.content).toContain("Dependency evidence in a real file");
      for (const call of f.calls) {
        const input = call.messages[1]!.content;
        expect(input).toContain("Original project brief");
        expect(input).toContain("Original source evidence");
        expect(input).not.toContain("Revised project brief");
        expect(input).not.toContain("Revised source evidence");
      }
      const response = await app.inject({ url: base + "/results" });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.headers["content-disposition"]).toContain("attachment");
      const result = response.json<{ files: { content: string; sha256: string }[] }>();
      expect(result.files).toHaveLength(2);
      for (const file of result.files)
        expect(createHash("sha256").update(file.content).digest("hex")).toBe(file.sha256);
      const other = f.projects.createProject("Other", "other", "other-owner").project;
      const zip = await app.inject({ url: base + "/results.zip" });
      expect(zip.statusCode).toBe(200);
      expect(zip.headers["content-type"]).toBe("application/zip");
      expect(zip.headers["content-disposition"]).toBe('attachment; filename="work-results.zip"');
      expect(zip.headers["cache-control"]).toBe("private, no-store");
      expect(zip.headers["x-content-type-options"]).toBe("nosniff");
      expect(zip.rawPayload.readUInt32LE(0)).toBe(0x04034b50);
      expect((await app.inject({ url: base + "/results.zip" })).rawPayload).toEqual(zip.rawPayload);
      expect(
        (
          await app.inject({
            url: `/api/v1/projects/${other.id}/work-dags/${graph.id}/results.zip`
          })
        ).statusCode
      ).toBe(404);
      expect(
        (
          await app.inject({
            url: "/api/v1/projects/" + other.id + "/work-dags/" + graph.id + "/results"
          })
        ).statusCode
      ).toBe(404);
      for (const suffix of ["results", "results.zip"]) {
        const missing = await app.inject(
          `/api/v1/projects/${other.id}/work-dags/${graph.id}/${suffix}`
        );
        expect(missing.statusCode).toBe(404);
        expect(missing.headers["cache-control"]).toBe("private, no-store");
        expect(missing.headers["content-disposition"]).toBeUndefined();
      }
      await autoTick(f, graph.id);
      expect(f.calls).toHaveLength(6);
      const artifact = graph.nodes[0]!.artifacts[0]!;
      f.db.sqlite
        .prepare("UPDATE work_artifact_versions SET bytes = bytes + 1 WHERE id = ?")
        .run(artifact.id);
      const failedJson = await app.inject({ url: base + "/results" });
      expect(failedJson.statusCode).toBe(409);
      expect(failedJson.headers["content-disposition"]).toBeUndefined();
      expect(failedJson.headers["cache-control"]).toBe("private, no-store");
      expect(failedJson.json()).toEqual({ error: "DEPENDENCY_ARTIFACT_MISSING" });
      expect((await app.inject({ url: base + "/results.zip" })).statusCode).toBe(409);
      f.db.sqlite
        .prepare("UPDATE work_artifact_versions SET bytes = ? WHERE id = ?")
        .run(artifact.bytes, artifact.id);
      expect((await app.inject({ url: base + "/results" })).statusCode).toBe(200);
      f.db.sqlite
        .prepare("UPDATE work_artifact_versions SET content = 'corrupt' WHERE id = ?")
        .run(graph.nodes[0]!.artifacts[0]!.id);
      expect((await app.inject({ url: base + "/results" })).statusCode).toBe(409);
      const brokenZip = await app.inject({ url: base + "/results.zip" });
      expect(brokenZip.statusCode).toBe(409);
      expect(brokenZip.headers["content-disposition"]).toBeUndefined();
      expect(brokenZip.headers["cache-control"]).toBe("private, no-store");
      expect(brokenZip.headers["content-type"]).toContain("application/json");
      expect(brokenZip.json()).toEqual({ error: "DEPENDENCY_ARTIFACT_MISSING" });
    } finally {
      await app.close();
    }
  });
  it("exports a ZIP above the JSON limit with every completed file intact", async () => {
    const content = "界".repeat(63_000);
    const f = await fixture({
      output: (request) =>
        request.task_type === "manager_work_draft"
          ? { files: [{ name: "result.md", content }] }
          : undefined
    });
    let graph = f.dag.create(f.project.id, owner, owner, {
      client_request_id: "large-zip",
      title: "Large result bundle",
      nodes: Array.from({ length: 11 }, (_, i) => ({
        id: "file-" + i,
        title: "File " + i,
        goal: "Create a report",
        depends_on: []
      }))
    });
    for (const node of graph.nodes) graph = await f.execute(graph, node.id);
    expect(graph.nodes.every((node) => node.status === "completed")).toBe(true);
    expect(() => f.dag.results(graph.id, owner)).toThrow("RESULTS_LIMIT");
    const zip = f.dag.resultsArchive(graph.id, owner);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.includes(Buffer.from('"complete": true'))).toBe(true);
    expect(zip.includes(Buffer.from("steps/11/011-result.md"))).toBe(true);
    expect(zip.length).toBeGreaterThan(Buffer.byteLength(content) * 11);
  });

  it("stops before a new child exceeds the total budget and counts earlier attempts after explicit continuation", async () => {
    const f = await fixture();
    let graph = arm(f, f.create(), 3);
    graph = await autoTick(f, graph.id);
    graph = await autoTick(f, graph.id);
    expect(graph.execution).toMatchObject({ status: "stopped", reason: "PLAN_REQUEST_LIMIT" });
    expect(f.calls).toHaveLength(2);
    expect(graph.nodes.flatMap((node) => node.attempts)).toHaveLength(1);
    expect(() => arm(f, graph, 3)).toThrow("PLAN_REQUEST_LIMIT");
    graph = arm(f, graph, 9);
    graph = await autoTick(f, graph.id);
    graph = await autoTick(f, graph.id);
    expect(graph.execution?.status).toBe("completed");
    expect(graph.usage?.model_requests).toBe(6);
    expect(graph.nodes.map((node) => node.attempts.length)).toEqual([1, 1, 1]);
  });
  it("corrects a rejected result once, rechecks it, then runs the dependent goal", async () => {
    let reviews = 0;
    const repairReason = "Добавьте обязательный итог по сумме 19 700.";
    const f = await fixture({
      output: (request) =>
        request.task_type === "manager_work_review" && ++reviews === 1
          ? { verdict: "FAIL", reason: repairReason }
          : request.task_type === "manager_work_draft" && reviews > 0
            ? { files: [{ name: "result.md", content: "Итог: 19 700" }] }
            : undefined
    });
    let graph = f.dag.create(f.project.id, owner, owner, {
      client_request_id: "adaptive-plan",
      title: "Проверенное предложение",
      nodes: nodes.slice(0, 2)
    });
    const settings = { action: "run_plan", acknowledge_cost: true, auto_repair: true } as const;
    expect(() => f.dag.control(graph.id, owner, { version: graph.version, ...settings })).toThrow(
      "INVALID_PLAN_BUDGET"
    );
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      ...settings,
      max_model_requests: 9
    });
    graph = await autoTick(f, graph.id);
    expect(graph.execution).toMatchObject({ status: "running", reason: "REPAIR_PENDING" });
    expect(graph.nodes[1]!.attempts).toHaveLength(0);
    expect(f.dag.results(graph.id, owner).files).toEqual([]);

    f.dag.get(graph.id, owner);
    expect(f.calls).toHaveLength(3);
    expect(f.store.pending()).toHaveLength(0);
    f.dag.advance();
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    expect(graph.nodes[0]!.attempts[1]?.repair).toEqual({
      rejected_attempt: 1,
      reason: repairReason
    });
    expect(f.store.pending()).toHaveLength(1);
    expect(graph.events.some((event) => event.message.includes("Добавлено исправление"))).toBe(
      true
    );

    graph = await autoTick(f, graph.id);
    expect(graph.nodes[0]!.status).toBe("completed");
    expect(graph.nodes[0]!.result?.review?.verdict).toBe("PASS");
    expect(f.calls[3]?.messages.at(-1)?.content).toContain(repairReason);
    expect(f.calls[3]?.messages.at(-1)?.content).toContain("Recompute totals independently");
    expect(f.dag.results(graph.id, owner).corrections).toEqual([
      { node_id: "brief", attempt: 2, method: "recalculate", outcome: "critic_pass" }
    ]);
    expect(f.calls).toHaveLength(6);
    graph = await autoTick(f, graph.id);
    expect(graph.execution?.status).toBe("completed");
    expect(graph.usage?.model_requests).toBe(9);
    expect(graph.nodes.map((node) => node.attempts.length)).toEqual([2, 1]);
    expect(f.dag.results(graph.id, owner).files).toHaveLength(2);
    expect(JSON.stringify(f.dag.results(graph.id, owner).files)).toContain("Итог: 19 700");
  });

  it.each([9, 15])(
    "replans independent work alongside a repair within %i requests",
    async (limit) => {
      let reviews = 0;
      const f = await fixture({
        maxConcurrentWork: 2,
        output: (request) =>
          request.task_type === "manager_work_review" && ++reviews === 1
            ? { verdict: "FAIL", reason: "Correct totals" }
            : undefined
      });
      let graph = f.dag.create(f.project.id, owner, owner, {
        client_request_id: "repair-wave-" + limit,
        title: "Parallel repair",
        nodes: [
          ...nodes,
          { id: "extra", title: "Extra", goal: "Check separate file", depends_on: [] }
        ]
      });
      graph = f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run_plan",
        acknowledge_cost: true,
        auto_repair: true,
        max_model_requests: limit
      });
      graph = await autoTick(f, graph.id);
      expect(graph.execution?.reason).toBe("REPAIR_PENDING");
      expect(graph.nodes.map((n) => n.attempts.length)).toEqual([1, 0, 1, 0]);
      f.dag.advance();
      graph = f.dag.get(graph.id, owner)!;
      expect(graph.nodes.map((n) => n.attempts.length)).toEqual([2, 0, 1, limit === 15 ? 1 : 0]);
      expect(graph.nodes[0]?.attempts[1]?.repair?.reason).toBe("Correct totals");
      expect(f.store.pending()).toHaveLength(limit === 15 ? 2 : 1);
      for (const child of f.store.pending()) await f.coordinator.execute(child.id, owner);
      graph = await autoTick(f, graph.id);
      expect(graph.execution?.status).toBe(limit === 15 ? "completed" : "stopped");
      expect(graph.nodes.map((n) => n.attempts.length)).toEqual(
        limit === 15 ? [2, 1, 1, 1] : [2, 0, 1, 0]
      );
      expect(f.calls.length).toBeLessThanOrEqual(limit);
    }
  );
  it("holds a repair at the budget boundary and stops after a second rejection", async () => {
    const f = await fixture({
      output: (request) =>
        request.task_type === "manager_work_review"
          ? { verdict: "FAIL", reason: "Отклонено в фикстуре" }
          : undefined
    });
    const armRepair = (graph: WorkDag, limit: number) =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run_plan",
        acknowledge_cost: true,
        auto_repair: true,
        max_model_requests: limit
      });
    let graph = armRepair(f.create(), 3);
    graph = await autoTick(f, graph.id);
    graph = await autoTick(f, graph.id);
    expect(graph.execution).toMatchObject({ status: "stopped", reason: "PLAN_REQUEST_LIMIT" });
    expect(graph.nodes[0]!.attempts).toHaveLength(1);
    expect(f.calls).toHaveLength(3);
    expect(() => armRepair(graph, 5)).toThrow("PLAN_REQUEST_LIMIT");
    graph = armRepair(graph, 12);
    graph = await autoTick(f, graph.id);
    graph = await autoTick(f, graph.id);
    expect(graph.execution).toMatchObject({ status: "failed", reason: "STEP_FAILED" });
    expect(graph.nodes.map((node) => node.attempts.length)).toEqual([2, 0, 0]);
    expect(f.dag.results(graph.id, owner).corrections).toEqual([
      { node_id: "brief", attempt: 2, method: "rebuild", outcome: "critic_rejected" }
    ]);
    expect(f.calls).toHaveLength(6);
    expect(f.dag.results(graph.id, owner).files).toEqual([]);
    const previous = f.dag.results(graph.id, owner).corrections;
    f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "retry",
      node_id: "brief",
      acknowledge_cost: true
    });
    expect(f.dag.get(graph.id, owner)?.nodes[0]?.attempts).toHaveLength(3);
    expect(f.dag.results(graph.id, owner).corrections).toEqual(previous);
  });

  it("does not launch a pending repair after the owner stops automation", async () => {
    const f = await fixture({
      output: (request) =>
        request.task_type === "manager_work_review"
          ? { verdict: "FAIL", reason: "Нужно дополнить результат" }
          : undefined
    });
    let graph = f.create();
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run_plan",
      acknowledge_cost: true,
      auto_repair: true,
      max_model_requests: 12
    });
    graph = await autoTick(f, graph.id);
    expect(graph.execution?.reason).toBe("REPAIR_PENDING");
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "stop_plan" });
    graph = await autoTick(f, graph.id);
    expect(graph.execution?.reason).toBe("STOPPED_BY_OWNER");
    expect(graph.nodes[0]!.attempts).toHaveLength(1);
    expect(f.calls).toHaveLength(3);
  });

  it("never retries a failed model step or starts an independent step behind it", async () => {
    let fail = true;
    const f = await fixture({
      onCall: () => {
        if (fail) throw new GatewayRunError("PROVIDER_ERROR", "mock", "fixture", true);
        return Promise.resolve();
      }
    });
    let graph = arm(f, f.create());
    graph = await autoTick(f, graph.id);
    for (let i = 0; i < 4; i++) graph = await autoTick(f, graph.id);
    expect(graph.execution).toMatchObject({ status: "failed", reason: "STEP_FAILED" });
    expect(f.calls).toHaveLength(1);
    expect(graph.nodes[2]!.attempts).toHaveLength(0);
    fail = false;
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "retry",
      node_id: "brief",
      acknowledge_cost: true
    });
    await f.coordinator.execute(graph.nodes[0]!.attempts[1]!.work_id, owner);
    graph = arm(f, f.dag.get(graph.id, owner)!);
    graph = await autoTick(f, graph.id);
    graph = await autoTick(f, graph.id);
    expect(graph.execution?.status).toBe("completed");
    expect(graph.usage?.model_requests).toBe(7);
    expect(graph.nodes.map((node) => node.attempts.length)).toEqual([2, 1, 1]);
  });
  it("waits for explicit complex-plan approval without repeating planning or waiving Critic", async () => {
    const f = await fixture({
      output: (request) =>
        request.task_type === "manager_work_plan"
          ? {
              summary: "Review required",
              instructions: "Create result.md",
              complexity: "complex",
              needs_critic: false,
              requires_external_actions: false
            }
          : undefined
    });
    let graph = arm(f, f.create());
    graph = await autoTick(f, graph.id);
    graph = await autoTick(f, graph.id);
    expect(graph.execution).toMatchObject({ status: "waiting", reason: "AWAITING_APPROVAL" });
    expect(f.calls).toHaveLength(1);
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "approve_step",
      node_id: "brief"
    });
    await f.coordinator.execute(graph.nodes[0]!.attempts[0]!.work_id, owner);
    graph = f.dag.get(graph.id, owner)!;
    expect(graph.nodes[0]!.result?.review?.verdict).toBe("PASS");
    expect(f.calls.map((request) => request.task_type)).toEqual([
      "manager_work_plan",
      "manager_work_draft",
      "manager_work_review"
    ]);
  });
  it("stops autostart, respects project pause/cancel and preserves files", async () => {
    const f = await fixture();
    let graph = arm(f, f.create());
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "stop_plan" });
    graph = await autoTick(f, graph.id);
    expect(f.calls).toHaveLength(0);
    graph = arm(f, graph);
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "pause" });
    graph = await autoTick(f, graph.id);
    expect(f.calls).toHaveLength(0);
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "resume" });
    graph = await autoTick(f, graph.id);
    const artifact = graph.nodes[0]!.artifacts[0]!;
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "cancel" });
    graph = await autoTick(f, graph.id);
    expect(graph.execution).toMatchObject({ status: "stopped", reason: "PROJECT_CANCELLED" });
    expect(f.calls).toHaveLength(2);
    expect(f.store.runtime.artifact(f.project.id, owner, artifact.id)?.metadata.sha256).toBe(
      artifact.sha256
    );
  });
  it("requires explicit continuation after restart and never repeats a completed step", async () => {
    const f = await fixture();
    let graph = await autoTick(f, arm(f, f.create()).id);
    const completed = graph.nodes[0]!.attempts[0]!.work_id;
    const restarted = new ManagerWorkCoordinator(f.deps);
    restarted.dag.recoverAutomation();
    restarted.dag.advance();
    graph = restarted.dag.get(graph.id, owner)!;
    expect(graph.execution).toMatchObject({ status: "paused", reason: "RESTART_REQUIRES_RESUME" });
    expect(f.calls).toHaveLength(2);
    graph = restarted.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run_plan",
      max_model_requests: 9,
      acknowledge_cost: true
    });
    restarted.dag.advance();
    for (const child of f.store.pending()) await restarted.execute(child.id, owner);
    expect(f.calls).toHaveLength(4);
    expect(restarted.dag.get(graph.id, owner)!.nodes[0]!.attempts[0]!.work_id).toBe(completed);
  });
  it("runs two independent Stars work items concurrently before their single dependent result", async () => {
    const simultaneous = Promise.withResolvers<void>();
    let activePlans = 0;
    let peakPlans = 0;
    const f = await fixture({
      maxConcurrentWork: 2,
      onCall: async (request) => {
        if (request.task_type !== "manager_work_plan") return;
        activePlans++;
        peakPlans = Math.max(peakPlans, activePlans);
        if (activePlans === 2) simultaneous.resolve();
        await simultaneous.promise;
        activePlans--;
      }
    });
    const root = f.dag.create(f.project.id, owner, owner, {
      client_request_id: "stars-parallel-and-join",
      title: "Parallel result",
      nodes: [nodes[0]!, nodes[2]!, { ...nodes[1]!, depends_on: ["brief", "independent"] }]
    });
    let graph = arm(f, root);
    f.dag.advance(graph.id);
    const admitted = f.store.pending();
    expect(admitted).toHaveLength(2);
    const bound = f.dag.get(graph.id, owner)!;
    expect(bound.nodes[2]!.attempts).toHaveLength(0);
    await Promise.all(admitted.map((work) => f.coordinator.execute(work.id, owner)));
    graph = f.dag.get(graph.id, owner)!;
    expect(peakPlans).toBe(2);
    const sources = graph.nodes
      .slice(0, 2)
      .flatMap((node) => node.artifacts.map((file) => file.id));
    graph = await autoTick(f, graph.id);
    expect(graph.nodes[2]!.status).toBe("completed");
    expect(graph.nodes[2]!.attempts[0]!.source_artifact_ids).toEqual(sources);
    expect(f.dag.results(graph.id, owner).files).toHaveLength(3);
  });

  it("keeps a Stars result unpublished after a workspace grant is revoked during the draft", async () => {
    let revoke = () => {};
    const f = await fixture({
      onCall: (request) => {
        if (request.task_type === "manager_work_draft") revoke();
        return Promise.resolve();
      }
    });
    revoke = () => {
      const profile = f.policy.getProfile(f.project.id)!;
      f.policy.updateProfile({
        projectId: f.project.id,
        baseLevel: "A0",
        overrides: [],
        expectedVersion: profile.version
      });
    };
    let graph = await autoTick(f, arm(f, f.create()).id);
    expect(graph.nodes[0]).toMatchObject({ status: "blocked", blocked_reason: "DENIED" });
    expect(graph.nodes[1]!.attempts).toHaveLength(0);
    expect(f.dag.results(graph.id, owner).files).toEqual([]);
    const calls = f.calls.length;
    graph = await autoTick(f, graph.id);
    expect(graph.nodes[0]!.attempts).toHaveLength(1);
    expect(f.calls).toHaveLength(calls);
  });

  it("keeps a Stars mission manually paused across project controls", async () => {
    const f = await fixture();
    let graph = arm(f, f.create());
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    const id = graph.nodes[0]!.attempts[0]!.work_id;
    graph = f.dag.controlMissionMode(graph.id, owner, graph.project_id, graph.version, "pause");
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "pause" });
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "resume" });
    expect(graph.mode).toBe("paused");
    expect(f.store.get(id, owner)?.status).toBe("paused");
    await autoTick(f, graph.id);
    expect(f.calls).toHaveLength(0);
    graph = f.dag.controlMissionMode(graph.id, owner, graph.project_id, graph.version, "resume");
    expect(graph.mode).toBe("active");
    expect(f.store.pending().map((work) => work.id)).toEqual([id]);
  });

  it("finishes an interrupted Stars cancellation on restart without replaying the child", async () => {
    const f = await fixture();
    let graph = arm(f, f.create());
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    const id = graph.nodes[0]!.attempts[0]!.work_id;
    const crash = vi.spyOn(f.coordinator, "control").mockImplementationOnce(() => {
      throw new Error("interrupted after graph save");
    });
    expect(() =>
      f.dag.controlMissionMode(graph.id, owner, graph.project_id, graph.version, "cancel")
    ).toThrow("interrupted after graph save");
    crash.mockRestore();
    expect(f.dag.get(graph.id, owner)?.mode).toBe("cancelled");
    expect(f.store.get(id, owner)?.status).toBe("queued");
    expect(f.store.pending()).toHaveLength(0);
    f.store.recover();
    f.dag.recoverAutomation();
    const child = f.store.get(id, owner)!;
    expect(child.status).toBe("cancelled");
    f.dag.recoverAutomation();
    expect(f.store.get(id, owner)?.version).toBe(child.version);
    graph = f.dag.get(graph.id, owner)!;
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: true });
    graph = f.dag.archive(graph.id, owner, { expected_version: graph.version, archived: false });
    expect(graph.mode).toBe("cancelled");
    await autoTick(f, graph.id);
    expect(f.calls).toHaveLength(0);
  });

  it("leaves a mismatched Stars attempt untouched when recovering a cancellation", async () => {
    const f = await fixture();
    let graph = arm(f, f.create());
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    const id = graph.nodes[0]!.attempts[0]!.work_id;
    const queued = f.store.get(id, owner)!;
    f.dag.controlMissionMode(graph.id, owner, graph.project_id, graph.version, "cancel");
    const current = f.store.get(id, owner)!;
    const stale = f.store.save({
      ...queued,
      version: current.version,
      dag_binding: { ...queued.dag_binding!, attempt: queued.dag_binding!.attempt + 1 }
    });
    f.dag.recoverAutomation();
    expect(f.store.get(id, owner)).toMatchObject({ version: stale.version, status: "queued" });
    expect(f.store.pending()).toHaveLength(0);
    expect(f.calls).toHaveLength(0);
  });

  it("refuses to resume a Stars mission after recovery finds an unknown dispatch", async () => {
    const f = await fixture();
    let graph = arm(
      f,
      f.dag.create(f.project.id, owner, owner, {
        client_request_id: "stars:" + "1".repeat(64),
        title: "Recovery",
        nodes
      })
    );
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    const queued = f.store.get(graph.nodes[0]!.attempts[0]!.work_id, owner)!;
    f.store.save({ ...queued, status: "running", inflight_run_id: "uncertain-fixture" });
    f.store.recover();
    f.dag.recoverAutomation();
    graph = f.dag.get(graph.id, owner)!;
    expect(graph.nodes[0]!.blocked_reason).toBe("RECOVERY_REQUIRED");
    expect(() =>
      f.dag.controlMissionMode(graph.id, owner, graph.project_id, graph.version, "resume")
    ).toThrow("RECOVERY_REQUIRED");
    expect(() =>
      f.dag.control(graph.id, owner, { version: graph.version, action: "stop_plan" })
    ).not.toThrow();
    graph = f.dag.get(graph.id, owner)!;
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "retry",
        node_id: graph.nodes[0]!.id,
        acknowledge_cost: true
      })
    ).toThrow("RECOVERY_REQUIRED");
    f.dag.advance();
    expect(f.calls).toHaveLength(0);
    expect(f.dag.get(graph.id, owner)?.nodes[0]!.attempts).toHaveLength(1);
  });

  it("reopens SQLite and resumes a paused Stars mission on the original graph and work IDs", async () => {
    const directory = mkdtempSync(join(tmpdir(), "stars-restart-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "stars.db");
    const f = await fixture({ path });
    let graph = await autoTick(f, arm(f, f.create()).id);
    const firstArtifact = graph.nodes[0]!.artifacts[0]!;
    f.dag.advance();
    graph = f.dag.get(graph.id, owner)!;
    const admitted = graph.nodes[1]!.attempts[0]!.work_id;
    expect(f.store.pending().map((work) => work.id)).toEqual([admitted]);
    f.close();

    const reopened = await fixture({ path });
    reopened.store.recover();
    reopened.dag.recoverAutomation();
    reopened.dag.advance();
    graph = reopened.dag.get(graph.id, owner, graph.project_id)!;
    expect(graph.execution?.reason).toBe("RESTART_REQUIRES_RESUME");
    expect(reopened.store.pending()).toEqual([]);
    expect(reopened.calls).toHaveLength(0);
    expect(reopened.dag.results(graph.id, owner).files[0]?.sha256).toBe(firstArtifact.sha256);

    graph = reopened.dag.controlMissionMode(
      graph.id,
      owner,
      graph.project_id,
      graph.version,
      "resume"
    );
    expect(graph.nodes[1]!.attempts.map((attempt) => attempt.work_id)).toEqual([admitted]);
    await reopened.coordinator.execute(admitted, owner);
    graph = reopened.dag.get(graph.id, owner)!;
    expect(graph.nodes[1]!.status).toBe("completed");
    expect(graph.nodes[0]!.artifacts[0]).toEqual(firstArtifact);
    expect(reopened.calls).toHaveLength(2);
    expect(reopened.dag.results(graph.id, owner).files).toHaveLength(2);
  });

  it("pauses an admitted step on restart and resumes the same attempt explicitly", async () => {
    const f = await fixture();
    const materials = f.projects.setMaterials(f.project.id, owner, {
      version: 0,
      instructions: "",
      attachments: [{ name: "terms.txt", content: "Original terms: 12 months" }]
    })!;
    let graph = await autoTick(f, arm(f, f.create()).id);
    f.projects.setMaterials(f.project.id, owner, {
      version: materials.version,
      instructions: "",
      attachments: [{ name: "terms.txt", content: "Updated terms: 24 months" }]
    });
    const previous = graph.nodes[0]!.artifacts[0]!;
    f.dag.advance();
    const queued = f.store.pending()[0]!;
    expect(queued.dag_binding?.node_id).toBe("document");

    const restarted = new ManagerWorkCoordinator(f.deps);
    restarted.dag.recoverAutomation();
    restarted.dag.advance();
    graph = restarted.dag.get(graph.id, owner)!;
    expect(graph.execution?.reason).toBe("RESTART_REQUIRES_RESUME");
    expect(graph.nodes[1]).toMatchObject({ status: "blocked", blocked_reason: "PAUSED" });
    expect(f.store.pending()).toEqual([]);
    await restarted.execute(queued.id, owner);
    expect(f.calls).toHaveLength(2);
    expect(restarted.dag.results(graph.id, owner).files.map((file) => file.id)).toEqual([
      previous.id
    ]);

    graph = restarted.dag.control(graph.id, owner, {
      version: graph.version,
      action: "resume_step",
      node_id: "document"
    });
    await restarted.execute(queued.id, owner);
    graph = restarted.dag.get(graph.id, owner)!;
    expect(graph.nodes[1]!.status).toBe("completed");
    expect(graph.nodes[1]!.attempts.map((attempt) => attempt.work_id)).toEqual([queued.id]);
    expect(graph.nodes[0]!.artifacts[0]!.sha256).toBe(previous.sha256);
    expect(f.calls[2]!.messages[1]!.content).toContain("Original terms: 12 months");
    expect(f.calls[2]!.messages[1]!.content).not.toContain("Updated terms: 24 months");
    expect(f.calls[2]!.messages[1]!.content).toContain("Dependency evidence in a real file");
    const archive = restarted.dag.resultsArchive(graph.id, owner);
    expect(archive.includes(Buffer.from("steps/01/001-result.md"))).toBe(true);
    expect(archive.includes(Buffer.from("steps/02/002-result.md"))).toBe(true);
    expect(f.calls).toHaveLength(4);
  });

  // Stage-three instruction, item 2: one dataset, one coherent journey through
  // normal launch, pause, restart, explicit retry and honest partial export.
  // Cancellation is terminal and retry needs a failed step, so those two are a
  // short separate branch on the same fixture (below), not a forced fake state.
  it("walks one material set through launch, pause, restart, explicit retry and an honest partial archive", async () => {
    const f = await fixture();
    const materials = f.projects.setMaterials(f.project.id, owner, {
      version: 0,
      instructions: "Original project brief",
      attachments: [{ name: "source.txt", content: "Original source evidence" }]
    })!;
    let graph = f.dag.create(f.project.id, owner, owner, {
      client_request_id: "stage3-one-dataset",
      title: "Stage-three coherent plan",
      nodes: nodes.slice(0, 2).map((node) => ({ ...node, requires_critic: true }))
    });
    // Owner must explicitly accept the cost before any dispatcher runs.
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "run_plan",
        max_model_requests: 9
      })
    ).toThrow("EXPLICIT_RETRY_REQUIRED");
    graph = arm(f, graph, 9);

    // Normal launch: the first wave completes the brief and admits the dependent
    // document child into the queue, but does not run it yet (cap = 1).
    graph = await autoTick(f, graph.id);
    expect(graph.nodes.map((node) => node.status)).toEqual(["completed", "pending"]);
    const briefArtifact = graph.nodes[0]!.artifacts[0]!;
    for (const call of f.calls) {
      expect(call.messages[1]!.content).toContain("Original project brief");
      expect(call.messages[1]!.content).toContain("Original source evidence");
    }

    // Honest partial export BEFORE the plan finishes: only the completed brief,
    // with complete:false and an accurate completed_steps counter.
    const partial = f.dag.resultsArchive(graph.id, owner);
    expect(partial.readUInt32LE(0)).toBe(0x04034b50);
    expect(partial.includes(Buffer.from('"complete": false'))).toBe(true);
    expect(partial.includes(Buffer.from('"completed_steps": 1'))).toBe(true);
    expect(partial.includes(Buffer.from("steps/01/001-result.md"))).toBe(true);
    expect(partial.includes(Buffer.from("steps/02/002-result.md"))).toBe(false);
    const partialJson = await (async () => {
      const app = buildApp({
        config: f.config,
        database: f.db,
        projectStore: f.projects,
        managerWorkStore: f.store,
        managerWorkCoordinator: f.coordinator
      });
      try {
        const base = "/api/v1/projects/" + f.project.id + "/work-dags/" + graph.id;
        const response = await app.inject({ url: base + "/results" });
        expect(response.statusCode).toBe(200);
        return response.json<{ files: { content: string; sha256: string }[] }>();
      } finally {
        await app.close();
      }
    })();
    expect(partialJson.files).toHaveLength(1);
    for (const file of partialJson.files)
      expect(createHash("sha256").update(file.content).digest("hex")).toBe(file.sha256);

    // Pause is a real project-mode transition; the admitted dependent child is
    // held, no new model call is made while paused.
    const callsBeforePause = f.calls.length;
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "pause" });
    expect(graph.mode).toBe("paused");
    expect(f.calls).toHaveLength(callsBeforePause);
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "resume" });
    expect(graph.mode).toBe("active");

    // Restart: a fresh coordinator reads the durable checkpoint, refuses to
    // auto-resume and preserves the already completed brief (no replay).
    f.dag.advance();
    const queued = f.store.pending()[0]!;
    expect(queued.dag_binding?.node_id).toBe("document");
    const restarted = new ManagerWorkCoordinator(f.deps);
    restarted.dag.recoverAutomation();
    restarted.dag.advance();
    graph = restarted.dag.get(graph.id, owner)!;
    expect(graph.execution).toMatchObject({ status: "paused", reason: "RESTART_REQUIRES_RESUME" });
    expect(graph.nodes[1]).toMatchObject({ status: "blocked", blocked_reason: "PAUSED" });
    const callsBeforeResume = f.calls.length;
    await restarted.execute(queued.id, owner);
    expect(f.calls).toHaveLength(callsBeforeResume); // no generation without explicit consent
    expect(restarted.dag.results(graph.id, owner).files.map((file) => file.id)).toEqual([
      briefArtifact.id
    ]);

    // Explicit retry/continuation of the dependent step: same attempt, original
    // materials, real dependency file content, no regenerated brief.
    graph = restarted.dag.control(graph.id, owner, {
      version: graph.version,
      action: "resume_step",
      node_id: "document"
    });
    await restarted.execute(queued.id, owner);
    graph = restarted.dag.get(graph.id, owner)!;
    expect(graph.nodes[1]!.status).toBe("completed");
    expect(graph.nodes[1]!.attempts.map((attempt) => attempt.work_id)).toEqual([queued.id]);
    expect(graph.nodes[0]!.artifacts[0]!.sha256).toBe(briefArtifact.sha256);
    expect(f.calls.at(-1)!.messages[1]!.content).toContain("Dependency evidence in a real file");
    expect(f.calls.at(-1)!.messages[1]!.content).toContain("Original source evidence");
    expect(f.calls.at(-1)!.messages[1]!.content).not.toContain("Revised project brief");
    const full = restarted.dag.resultsArchive(graph.id, owner);
    expect(full.includes(Buffer.from('"complete": true'))).toBe(true);
    expect(full.includes(Buffer.from('"completed_steps": 2'))).toBe(true);
    expect(full.includes(Buffer.from("steps/02/002-result.md"))).toBe(true);

    // Materials were edited mid-flight; the dependent step still used the
    // original snapshot pinned to the plan, never the revised text.
    f.projects.setMaterials(f.project.id, owner, {
      version: materials.version,
      instructions: "Revised project brief",
      attachments: [{ name: "source.txt", content: "Revised source evidence" }]
    });
    for (const call of f.calls) {
      expect(call.messages[1]!.content).not.toContain("Revised project brief");
      expect(call.messages[1]!.content).not.toContain("Revised source evidence");
    }
  });

  // Cancellation is a terminal branch of the same dataset: it must not invoke a
  // paid dispatcher, must keep the completed sibling result and must refuse an
  // implicit retry (EXPLICIT_RETRY_REQUIRED).
  it("keeps the one-dataset journey honest for the cancellation branch", async () => {
    const f = await fixture();
    let graph = await f.execute(f.create(), "independent");
    const preserved = structuredClone(graph.nodes[2]);
    graph = arm(f, graph);
    const calls = f.calls.length;
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "cancel_step",
      node_id: "brief"
    });
    expect(graph.execution).toMatchObject({ status: "stopped", reason: "STEP_CANCELLED_BY_OWNER" });
    expect(graph.nodes.map((node) => node.status)).toEqual(["cancelled", "blocked", "completed"]);
    expect(graph.nodes[2]).toEqual(preserved);
    expect(f.calls).toHaveLength(calls);
    expect(() =>
      f.dag.control(graph.id, owner, {
        version: graph.version,
        action: "retry",
        node_id: "brief",
        acknowledge_cost: true
      })
    ).toThrow("EXPLICIT_RETRY_REQUIRED");
  });

  it("invalidates autostart consent when an unstarted goal is edited while paused", async () => {
    const f = await fixture();
    let graph = arm(f, f.create());
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "pause" });
    graph = f.dag.edit(
      graph.id,
      owner,
      graph.version,
      nodes.map((node) => ({ ...node, goal: node.goal + " updated" }))
    );
    graph = f.dag.control(graph.id, owner, { version: graph.version, action: "resume" });
    graph = await autoTick(f, graph.id);
    expect(graph.execution).toMatchObject({ status: "stopped", reason: "PLAN_EDITED" });
    expect(f.calls).toHaveLength(0);
    graph = await autoTick(f, arm(f, graph).id);
    expect(graph.nodes[0]!.status).toBe("completed");
  });
  it("requires a clear emergency/privacy gate before arming and before scheduling", async () => {
    const f = await fixture();
    let graph = f.create();
    f.deps.emergency.activateProcess("test stop");
    expect(() => arm(f, graph)).toThrow("EMERGENCY_STOP");
    expect(f.calls).toHaveLength(0);
    const fresh = await fixture();
    graph = arm(fresh, fresh.create());
    const token = await fresh.coordinator.quiesce(owner);
    fresh.dag.advance();
    fresh.coordinator.releaseQuiescence(token);
    graph = fresh.dag.get(graph.id, owner)!;
    expect(graph.execution).toMatchObject({ status: "paused", reason: "OWNER_QUIESCED" });
    fresh.dag.advance();
    expect(fresh.calls).toHaveLength(0);
  });
  it("detects cycles/missing nodes before creating a work or spending, and keeps HTTP scope", async () => {
    const f = await fixture();
    const app = buildApp({
      config: f.config,
      database: f.db,
      projectStore: f.projects,
      managerWorkStore: f.store,
      managerWorkCoordinator: f.coordinator
    });
    try {
      const base = "/api/v1/projects/" + f.project.id + "/work-dags";
      const bad = await app.inject({
        method: "POST",
        url: base,
        payload: {
          client_request_id: "cyclic",
          title: "Cycle",
          nodes: [nodes[0], { ...nodes[1]!, depends_on: ["document"] }]
        }
      });
      expect(bad.statusCode).toBe(409);
      expect(bad.json()).toEqual({ error: "DAG_CYCLE" });
      expect(f.store.list(f.project.id, owner)).toEqual([]);
      expect(f.calls).toEqual([]);
      expect(() =>
        f.dag.create(f.project.id, owner, owner, {
          client_request_id: "missing",
          title: "Missing",
          nodes: [{ ...nodes[0]!, depends_on: ["absent"] }]
        })
      ).toThrow("DAG_DEPENDENCY_MISSING");
      const good = await app.inject({
        method: "POST",
        url: base,
        payload: { client_request_id: "valid", title: "Plan", nodes }
      });
      expect(good.statusCode).toBe(201);
      const g = good.json<WorkDag>();
      expect((await app.inject({ url: base + "/" + g.id + "/checkpoints" })).json()).toMatchObject({
        items: [{ version: 1 }]
      });
      const other = f.projects.createProject("Other", "other", "other-owner").project;
      expect(
        (await app.inject({ url: "/api/v1/projects/" + other.id + "/work-dags/" + g.id }))
          .statusCode
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "POST",
            url: base + "/" + g.id + "/control",
            payload: { version: 1, action: "run", node_id: "document" }
          })
        ).statusCode
      ).toBe(409);
      const launched = await app.inject({
        method: "POST",
        url: base + "/" + g.id + "/control",
        payload: { version: 1, action: "run", node_id: "brief" }
      });
      expect(launched.statusCode).toBe(200);
      const work = launched.json<WorkDag>().nodes[0]!.attempts[0]!.work_id;
      await f.coordinator.execute(work, owner);
      const completed = (await app.inject({ url: base + "/" + g.id })).json<WorkDag>();
      const artifact = completed.nodes[0]!.artifacts[0]!;
      const download = await app.inject({
        url: "/api/v1/projects/" + f.project.id + "/work-artifacts/" + artifact.id + "/download"
      });
      expect(download.statusCode).toBe(200);
      expect(download.body).toContain("Dependency evidence");
    } finally {
      await app.close();
    }
  });

  it("edits unstarted steps, excludes started changes, passes real versioned dependency evidence", async () => {
    const f = await fixture();
    let g = f.create();
    expect(g.nodes[1]).toMatchObject({ status: "blocked", blocked_reason: "DEPENDENCIES:brief" });
    g = f.dag.edit(
      g.id,
      owner,
      g.version,
      nodes.map((n) => (n.id === "document" ? { ...n, goal: "Use exact evidence" } : n))
    );
    expect(() => f.dag.edit(g.id, owner, 1, nodes)).toThrow("STALE_DAG");
    g = await f.execute(g, "brief");
    expect(g.nodes.map((n) => n.status)).toEqual(["completed", "pending", "pending"]);
    expect(() =>
      f.dag.edit(
        g.id,
        owner,
        g.version,
        nodes.map((n) => (n.id === "brief" ? { ...n, title: "Changed started" } : n))
      )
    ).toThrow("STEP_ALREADY_STARTED");
    g = await f.execute(g, "document");
    const a = g.nodes[0]!.artifacts[0]!,
      b = g.nodes[1]!.artifacts[0]!;
    expect(a.version).toBe(1);
    expect(b.version).toBe(2);
    expect(b.work_id).not.toBe(a.work_id);
    expect(a.sha256).toHaveLength(64);
    expect(g.nodes[1]!.attempts[0]!.source_artifact_ids).toEqual([a.id]);
    expect(f.calls[2]!.messages[1]!.content).toContain("Dependency evidence in a real file");
    expect(g.nodes[1]!.result?.sources).toHaveLength(2);
    expect(g.nodes[1]!.result?.sources[0]).toMatchObject({
      provider: "mock",
      model: "manager-b0.1"
    });
    expect(() =>
      f.dag.control(g.id, owner, { version: g.version, action: "run", node_id: "brief" })
    ).toThrow("STEP_NOT_READY");
    expect(f.calls).toHaveLength(4);
  });

  it("never retries automatically; only a selected failed step gets a new bounded attempt", async () => {
    let fail = true;
    const f = await fixture({
      onCall: (r) => {
        const goal = JSON.parse(r.messages[1]!.content) as { goal: string };
        if (goal.goal === nodes[0]!.goal && fail)
          throw new GatewayRunError("PROVIDER_ERROR", "mock", "fixture failure", true);
        return Promise.resolve();
      }
    });
    let g = f.create();
    g = await f.execute(g, "independent");
    const successfulId = g.nodes[2]!.attempts[0]!.work_id;
    g = await f.execute(g, "brief");
    expect(g.nodes[0]!.status).toBe("failed");
    expect(g.nodes[0]!.result?.timing?.attempt).toBe(1);
    expect(g.nodes[0]!.result?.timing?.tool_ms).toBeUndefined();
    expect(g.nodes[0]!.result?.timing?.model_ms).toBeUndefined();
    expect(g.nodes[1]!.status).toBe("blocked");
    expect(f.calls).toHaveLength(3);
    f.dag.reconcileAll();
    expect(f.calls).toHaveLength(3);
    expect(() =>
      f.dag.control(g.id, owner, { version: g.version, action: "retry", node_id: "brief" })
    ).toThrow("EXPLICIT_RETRY_REQUIRED");
    expect(() =>
      f.dag.control(g.id, owner, {
        version: g.version,
        action: "retry",
        node_id: "independent",
        acknowledge_cost: true
      })
    ).toThrow("EXPLICIT_RETRY_REQUIRED");
    fail = false;
    g = f.dag.control(g.id, owner, {
      version: g.version,
      action: "retry",
      node_id: "brief",
      acknowledge_cost: true
    });
    await f.coordinator.execute(g.nodes[0]!.attempts[1]!.work_id, owner);
    g = f.dag.get(g.id, owner)!;
    expect(g.nodes[0]!.status).toBe("completed");
    expect(g.nodes[0]!.attempts).toHaveLength(2);
    expect(g.nodes[0]!.result?.timing?.attempt).toBe(2);
    expect(g.nodes[0]!.result?.timing?.work_id).toBe(g.nodes[0]!.attempts[1]!.work_id);
    expect(g.nodes[2]!.attempts[0]!.work_id).toBe(successfulId);
    expect(g.nodes[2]!.attempts).toHaveLength(1);
    expect(f.calls).toHaveLength(5);
  });

  it("persists project pause/cancel and resumes at a completed stage boundary", async () => {
    let pause = () => undefined;
    const f = await fixture({
      onCall: () => {
        pause();
        return Promise.resolve();
      }
    });
    let g = f.create();
    pause = () => {
      const latest = f.dag.get(g.id, owner)!;
      f.dag.control(g.id, owner, { version: latest.version, action: "pause" });
      pause = () => undefined;
    };
    g = await f.execute(g, "brief");
    expect(g.mode).toBe("paused");
    expect(g.nodes[0]).toMatchObject({ status: "blocked", blocked_reason: "PAUSED" });
    expect(f.calls).toHaveLength(1);
    expect(f.create().id).toBe(g.id); // request replay remains idempotent
    g = f.dag.control(g.id, owner, { version: g.version, action: "resume" });
    await f.coordinator.execute(g.nodes[0]!.attempts[0]!.work_id, owner);
    g = f.dag.get(g.id, owner)!;
    expect(f.calls).toHaveLength(2);
    expect(g.nodes[0]!.status).toBe("completed");
    g = f.dag.control(g.id, owner, { version: g.version, action: "cancel" });
    expect(g.nodes.map((n) => n.status)).toEqual(["completed", "cancelled", "cancelled"]);
    expect(f.store.dag.projectMode(f.project.id, owner)).toBe("cancelled");
    expect(() => f.dag.control(g.id, owner, { version: g.version, action: "resume" })).toThrow(
      "PROJECT_CANCELLED"
    );
  });

  it("reopens a disk graph without reissuing completed actions and requires explicit uncertain retry", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kosmora-dag-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const f = await fixture({ path: join(directory, "dag.db") });
    let g = await f.execute(f.create(), "brief");
    g = f.dag.control(g.id, owner, { version: g.version, action: "run", node_id: "document" });
    const interrupted = f.store.get(g.nodes[1]!.attempts[0]!.work_id, owner)!;
    f.store.save({ ...interrupted, status: "running", inflight_run_id: "uncertain-provider" });
    f.close();
    const reopened = openDatabase(join(directory, "dag.db"));
    cleanups.push(() => reopened.close());
    await runMigrations(reopened);
    const store = new ManagerWorkStore(reopened.sqlite);
    const coordinator = new ManagerWorkCoordinator({
      ...f.deps,
      store,
      projects: new ProjectStore(reopened.sqlite),
      policy: new PolicyStore(reopened.sqlite),
      emergency: new EmergencyStopStore(reopened.sqlite),
      ownerBudget: new AccountStore(reopened.sqlite)
    });
    store.recover();
    coordinator.dag.reconcileAll();
    g = coordinator.dag.get(g.id, owner)!;
    expect(g.nodes[0]!.status).toBe("completed");
    expect(g.nodes[1]).toMatchObject({ status: "failed", blocked_reason: "RECOVERY_REQUIRED" });
    await coordinator.execute(interrupted.id, owner);
    expect(f.calls).toHaveLength(2);
    g = coordinator.dag.control(g.id, owner, {
      version: g.version,
      action: "retry",
      node_id: "document",
      acknowledge_cost: true
    });
    await coordinator.execute(g.nodes[1]!.attempts[1]!.work_id, owner);
    expect(coordinator.dag.get(g.id, owner)!.nodes[1]!.status).toBe("completed");
    expect(f.calls).toHaveLength(4);
  });

  it("keeps a crash-before-binding child dormant, even during a project resume", async () => {
    const f = await fixture();
    let g = f.create();
    const orphan = f.store.create(
      f.project.id,
      owner,
      owner,
      {
        client_request_id: "orphan",
        goal: "Orphan",
        worker_role: "analyst",
        max_model_requests: 3,
        max_input_tokens: 32000,
        max_output_tokens: 6000
      },
      true,
      { graph_id: g.id, node_id: "brief", attempt: 1, bound: false }
    )!;
    g = f.dag.control(g.id, owner, { version: g.version, action: "pause" });
    f.dag.control(g.id, owner, { version: g.version, action: "resume" });
    expect(f.store.get(orphan.id, owner)!.status).toBe("paused");
    expect(() => f.coordinator.control(orphan.id, owner, orphan.version, "resume")).toThrow(
      "DAG_NOT_BOUND"
    );
    await f.coordinator.execute(orphan.id, owner);
    expect(f.calls).toHaveLength(0);
  });

  it("reserves owner budget before dispatch and reconciles only after canonical usage is committed", async () => {
    const holds = new Map<string, string>(),
      reconciled: string[] = [];
    const budget: WorkOwnerBudget = {
      reserve: (o, run, attempt, max, kind, chat, provider, model) => {
        expect(o).toBe(owner);
        expect(attempt).toBeGreaterThanOrEqual(0);
        expect(max).toBeGreaterThan(100);
        expect(kind).toBe("main");
        expect(chat).toBe(f.project.id);
        expect(provider).toBe("mock");
        expect(model).toBe("manager-b0.1");
        const id = "hold-" + run;
        holds.set(id, run);
        return id;
      },
      completeReservation: (id, kind, input, output) => {
        expect(kind).toBe("main");
        expect(input).toBe(100);
        expect(output).toBe(80);
        expect(f.projects.getRun(holds.get(id)!, owner)?.status).toBe("succeeded");
        holds.delete(id);
        reconciled.push(id);
      },
      uncertainReservation: () => {
        throw new Error("unexpected uncertainty");
      },
      releaseBeforeDispatch: () => {
        throw new Error("unexpected local release");
      }
    };
    const f = await fixture({
      ownerBudget: budget,
      onCall: () => {
        expect(holds.size).toBe(1);
        return Promise.resolve();
      }
    });
    const g = await f.execute(f.create(), "brief");
    expect(g.nodes[0]!.status).toBe("completed");
    expect(reconciled).toHaveLength(2);
    expect(holds.size).toBe(0);
    expect(f.store.holds()).toEqual([]);
  });

  it("stops before dispatch when owner reservation is refused", async () => {
    const f = await fixture({
      ownerBudget: {
        reserve: () => {
          throw new Error("quota");
        },
        completeReservation: () => undefined,
        uncertainReservation: () => undefined,
        releaseBeforeDispatch: () => undefined
      }
    });
    const g = await f.execute(f.create(), "brief");
    expect(f.calls).toHaveLength(0);
    expect(g.nodes[0]).toMatchObject({ status: "failed", blocked_reason: "OWNER_BUDGET_REFUSED" });
  });

  it("global privacy snapshots freeze writes, terminally reconcile only after release and require explicit retry", async () => {
    let begin!: () => void, finish!: () => void;
    const began = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const late = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const f = await fixture({
      onCall: async () => {
        begin();
        await late;
      }
    });
    let graph = f.create();
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "run",
      node_id: "brief"
    });
    const workId = graph.nodes[0]!.attempts[0]!.work_id;
    const executing = f.coordinator.execute(workId, owner).catch(() => undefined);
    await began;
    const before = f.store.runtime.checkpoints(f.project.id, owner, workId).length;
    const at = new Date().toISOString();
    f.db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES (?,1,'quiescing','snapshot',?,?)"
      )
      .run(owner, at, at);
    const drain = f.coordinator.quiesceOwner(owner);
    expect(() => f.store.save(f.store.get(workId, owner)!)).toThrow("OWNER_QUIESCED");
    expect(() =>
      f.dag.create(f.project.id, owner, owner, { client_request_id: "late", title: "Late", nodes })
    ).toThrow("OWNER_QUIESCED");
    expect(() => f.coordinator.resumeOwner(owner)).toThrow("OWNER_NOT_SETTLED");
    finish();
    await drain;
    await executing;
    expect(f.store.get(workId, owner)!.status).toBe("running");
    expect(f.store.runtime.checkpoints(f.project.id, owner, workId)).toHaveLength(before);
    expect(() => f.coordinator.resumeOwner(owner)).toThrow("OWNER_DATA_FENCED");
    f.db.sqlite
      .prepare(
        "UPDATE kosmora_owner_data_lifecycle SET state='active' WHERE owner_id=? AND epoch=1"
      )
      .run(owner);
    f.coordinator.resumeOwner(owner);
    expect(f.store.get(workId, owner)).toMatchObject({
      status: "failed",
      error_code: "OWNER_PRIVACY_INTERRUPTED"
    });
    expect(f.store.runtime.checkpoints(f.project.id, owner, workId)).toHaveLength(before + 1);
    expect(f.store.pending()).toEqual([]);
    await f.coordinator.execute(workId, owner);
    expect(f.calls).toHaveLength(1);
    expect(
      f.db.sqlite.prepare("SELECT status FROM kosmora_usage_holds WHERE owner_id=?").get(owner)
    ).toMatchObject({ status: "uncertain" });
    graph = await f.execute(graph, "independent");
    expect(graph.nodes.find((node) => node.id === "independent")?.status).toBe("completed");
    expect(f.calls).toHaveLength(3);
    graph = f.dag.control(graph.id, owner, {
      version: graph.version,
      action: "retry",
      node_id: "brief",
      acknowledge_cost: true
    });
    await f.coordinator.execute(graph.nodes[0]!.attempts.at(-1)!.work_id, owner);
    expect(f.dag.get(graph.id, owner)!.nodes[0]!.status).toBe("completed");
    expect(f.calls).toHaveLength(5);
  });

  it("quiesce drains even a late provider, retains uncertain holds and fences every late write", async () => {
    let begin!: () => void, finish!: () => void;
    const began = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const late = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const uncertain: string[] = [];
    const f = await fixture({
      ownerBudget: {
        reserve: () => "uncertain-hold",
        completeReservation: () => {
          throw new Error("must not release uncertain hold");
        },
        uncertainReservation: (id) => {
          uncertain.push(id);
        },
        releaseBeforeDispatch: () => {
          throw new Error("dispatched uncertainty must remain counted");
        }
      },
      onCall: async () => {
        begin();
        await late;
      }
    });
    let g = f.create();
    g = f.dag.control(g.id, owner, { version: g.version, action: "run", node_id: "brief" });
    const workId = g.nodes[0]!.attempts[0]!.work_id;
    const executing = f.coordinator.execute(workId, owner);
    await began;
    let settled = false;
    const drain = f.coordinator.quiesce(owner).then((token) => {
      settled = true;
      return token;
    });
    expect(() => f.store.save(f.store.get(workId, owner)!)).toThrow("OWNER_QUIESCED");
    expect(() => f.store.dag.save(g, "Late write")).toThrow("OWNER_QUIESCED");
    expect(settled).toBe(false);
    expect(() =>
      f.coordinator.releaseQuiescence({ owner_id: owner, epoch: 1, settled: true })
    ).toThrow("OWNER_NOT_SETTLED");
    finish();
    const token = await drain;
    await executing;
    expect(token).toMatchObject({ owner_id: owner, settled: true });
    expect(uncertain).toEqual(["uncertain-hold"]);
    expect(f.store.get(workId, owner)!.status).toBe("cancelled");
    expect(f.store.runtime.artifacts(f.project.id, owner)).toEqual([]);
    const checkpointCount = f.store.runtime.checkpoints(f.project.id, owner, workId).length;
    await f.coordinator.execute(workId, owner).catch(() => undefined);
    expect(f.store.runtime.checkpoints(f.project.id, owner, workId)).toHaveLength(checkpointCount);
    expect(f.dag.get(g.id, owner)!.mode).toBe("paused");
    f.coordinator.releaseQuiescence(token);
    expect(() => f.coordinator.releaseQuiescence(token)).toThrow("OWNER_NOT_SETTLED");
    expect(
      f.dag.create(f.project.id, owner, owner, {
        client_request_id: "after-export",
        title: "Fresh plan",
        nodes
      }).mode
    ).toBe("active");
  });
  it("keeps Manager approval explicit and resumes without repeating its plan", async () => {
    const f = await fixture({
      output: (request) =>
        request.task_type === "manager_work_plan"
          ? {
              summary: "Risky plan",
              instructions: "Create file",
              complexity: "complex",
              needs_critic: true,
              requires_external_actions: false
            }
          : request.task_type === "manager_work_review"
            ? { verdict: "PASS", reason: "Verified contents" }
            : { files: [{ name: "result.md", content: "Complete file" }] }
    });
    let g = await f.execute(f.create(), "brief");
    expect(g.nodes[0]).toMatchObject({ status: "blocked", blocked_reason: "AWAITING_APPROVAL" });
    expect(g.nodes[0]!.result?.plan_summary).toBe("Risky plan");
    expect(f.calls).toHaveLength(1);
    g = f.dag.control(g.id, owner, {
      version: g.version,
      action: "approve_step",
      node_id: "brief"
    });
    await f.coordinator.execute(g.nodes[0]!.attempts[0]!.work_id, owner);
    g = f.dag.get(g.id, owner)!;
    expect(g.nodes[0]!.status).toBe("completed");
    expect(g.nodes[0]!.result?.review?.verdict).toBe("PASS");
    expect(f.calls).toHaveLength(3);
  });

  it("does not silently truncate dependency files beyond the bounded context", async () => {
    const f = await fixture({
      output: (request) =>
        request.task_type === "manager_work_draft"
          ? { files: [{ name: "result.md", content: "x".repeat(25000) }] }
          : undefined
    });
    const g = await f.execute(f.create(), "brief");
    expect(() =>
      f.dag.control(g.id, owner, { version: g.version, action: "run", node_id: "document" })
    ).toThrow("DEPENDENCY_CONTEXT_LIMIT");
    expect(f.calls).toHaveLength(2);
    expect(g.nodes[1]!.attempts).toHaveLength(0);
  });

  it("executes only one action at a time and leaves another ready launch queued", async () => {
    let begin!: () => void, finish!: () => void;
    const began = new Promise<void>((resolve) => {
      begin = resolve;
    });
    const late = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let first = true;
    const f = await fixture({
      onCall: async () => {
        if (first) {
          first = false;
          begin();
          await late;
        }
      }
    });
    let g = f.create();
    g = f.dag.control(g.id, owner, { version: g.version, action: "run", node_id: "brief" });
    const a = g.nodes[0]!.attempts[0]!.work_id;
    g = f.dag.control(g.id, owner, { version: g.version, action: "run", node_id: "independent" });
    const b = g.nodes[2]!.attempts[0]!.work_id;
    const executing = f.coordinator.execute(a, owner);
    await began;
    await f.coordinator.execute(b, owner);
    expect(f.calls).toHaveLength(1);
    expect(f.store.get(b, owner)!.status).toBe("queued");
    finish();
    await executing;
    await f.coordinator.execute(b, owner);
    expect(f.calls).toHaveLength(4);
    expect(f.dag.get(g.id, owner)!.nodes[2]!.status).toBe("completed");
  });
  it("recovers publication committed before the final status without invoking actions again", async () => {
    const f = await fixture();
    let g = f.create();
    g = f.dag.control(g.id, owner, { version: g.version, action: "run", node_id: "brief" });
    const work = f.store.get(g.nodes[0]!.attempts[0]!.work_id, owner)!;
    const draft = { files: [{ name: "result.md", content: "Already published" }] };
    const running = f.store.save({
      ...work,
      status: "running",
      stage: "publish",
      draft,
      plan: {
        summary: "Plan",
        instructions: "Save file",
        complexity: "simple",
        needs_critic: false,
        requires_external_actions: false
      }
    });
    f.store.publish(running.id, owner, draft);
    expect(f.store.recover()).toBe(1);
    g = f.dag.get(g.id, owner)!;
    expect(g.nodes[0]!.status).toBe("completed");
    expect(g.nodes[0]!.artifacts[0]!.version).toBe(1);
    await f.coordinator.execute(running.id, owner);
    expect(f.calls).toHaveLength(0);
    expect(f.store.file(running.id, owner, "result.md")).toBe("Already published");
  });
  it("allows editing an unstarted step after a crash left a prepared orphan", async () => {
    const f = await fixture();
    let g = f.create();
    const node = g.nodes[0]!;
    const key =
      "dag:" +
      g.id +
      ":" +
      createHash("sha256")
        .update(JSON.stringify({ id: node.id, goal: node.goal, depends_on: node.depends_on }))
        .digest("hex")
        .slice(0, 16) +
      ":1";
    const orphan = f.store.create(
      g.project_id,
      owner,
      owner,
      {
        client_request_id: key,
        goal: node.goal,
        worker_role: "analyst",
        max_model_requests: 3,
        max_input_tokens: 32000,
        max_output_tokens: 6000
      },
      true,
      { graph_id: g.id, node_id: node.id, attempt: 1, bound: false }
    )!;
    g = f.dag.edit(
      g.id,
      owner,
      g.version,
      nodes.map((n) => (n.id === node.id ? { ...n, goal: "Updated goal" } : n))
    );
    g = await f.execute(g, "brief");
    expect(g.nodes[0]!.status).toBe("completed");
    expect(g.nodes[0]!.attempts[0]!.work_id).not.toBe(orphan.id);
    expect(f.store.get(orphan.id, owner)!.status).toBe("paused");
    expect(f.calls).toHaveLength(2);
  });

  describe("bounded concurrency (cap=2)", () => {
    const directRequest = (id: string) => ({
      client_request_id: id,
      goal: "Create " + id,
      worker_role: "analyst" as const,
      max_model_requests: 3,
      max_input_tokens: 32000,
      max_output_tokens: 6000
    });

    it("launches two independent nodes in one wave, re-reading graph.version between CAS writes", async () => {
      const f = await fixture({ maxConcurrentWork: 2 });
      let graph = f.dag.create(f.project.id, owner, owner, {
        client_request_id: "concurrent-wave",
        title: "Concurrent wave",
        nodes: [nodes[0]!, nodes[2]!]
      });
      graph = arm(f, graph, 9);
      const versionBefore = graph.version;
      f.dag.advance();
      const launched = f.dag.get(graph.id, owner)!;
      expect(launched.nodes.filter((node) => node.attempts.length)).toHaveLength(2);
      expect(launched.version).toBeGreaterThan(versionBefore);
      expect(launched.execution_waves).toEqual([["brief", "independent"]]);
      // Both children were prepared and bound without a STALE_DAG conflict.
      for (const node of launched.nodes)
        expect(f.store.get(node.attempts[0]!.work_id, owner)?.dag_binding?.bound).toBe(true);
      await Promise.all(f.store.pending().map((child) => f.coordinator.execute(child.id, owner)));
      expect(f.dag.get(graph.id, owner)!.nodes.every((node) => node.status === "completed")).toBe(
        true
      );
    });

    it("admits exactly the shared cap, then runs a fenced third Work after release", async () => {
      const f = await fixture({ maxConcurrentWork: 2 });
      const works = ["first", "second", "third"].map((id) =>
        f.store.create(f.project.id, owner, owner, directRequest(id))!
      );
      await Promise.all(works.slice(0, 2).map((w) => f.coordinator.execute(w.id, owner)));
      expect(works.slice(0, 2).every((w) => f.store.get(w.id, owner)?.status === "completed")).toBe(
        true
      );
      expect(f.store.get(works[2]!.id, owner)?.status).toBe("queued");
      await f.coordinator.execute(works[2]!.id, owner);
      expect(f.store.get(works[2]!.id, owner)?.status).toBe("completed");
    });

    it("reserves one budget per first-wave node (up to cap) without double-charging", async () => {
      const f = await fixture({ maxConcurrentWork: 2 });
      const wide = f.dag.create(f.project.id, owner, owner, {
        client_request_id: "budget-cap",
        title: "Budget cap",
        nodes: [nodes[0]!, nodes[2]!]
      });
      // Two independent ready nodes: the first wave reserves 3 * 2 = 6.
      expect(() => arm(f, wide, 5)).toThrow("PLAN_REQUEST_LIMIT");
      expect(() => arm(f, wide, 6)).not.toThrow();
      const chained = f.dag.create(f.project.id, owner, owner, {
        client_request_id: "budget-chained",
        title: "Chained budget",
        nodes: [nodes[0]!, nodes[1]!]
      });
      // A dependency plan has only one ready node in the first wave: reserve 3,
      // not 3 * cap, so the UI's nodes*3 limit (6) still admits the whole plan.
      expect(() => arm(f, chained, 6)).not.toThrow();
      const g = await autoTick(f, chained.id);
      expect(g.nodes[0]!.status).toBe("completed");
      expect(g.execution?.status).not.toBe("stopped");
    });

    it("never exceeds the cap while a first part is still executing", async () => {
      let begin!: () => void, finish!: () => void;
      const began = new Promise<void>((resolve) => {
        begin = resolve;
      });
      const late = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let first = true;
      const f = await fixture({
        maxConcurrentWork: 2,
        onCall: async () => {
          if (first) {
            first = false;
            begin();
            await late;
          }
        }
      });
      const graph = arm(f, f.create(), 9);
      f.dag.advance();
      const children = f.store.pending().map((w) => w.id);
      expect(children).toHaveLength(2);
      const runs = children.map((id) => f.coordinator.execute(id, owner));
      await began;
      // A third direct launch is still fenced by the shared in-memory cap.
      const extra = f.store.create(f.project.id, owner, owner, directRequest("extra"))!;
      await f.coordinator.execute(extra.id, owner);
      expect(f.store.get(extra.id, owner)?.status).toBe("queued");
      expect(f.coordinator.capacity()).toBe(2);
      finish();
      await Promise.all(runs);
      expect(children.every((id) => f.store.get(id, owner)?.status === "completed")).toBe(true);
      // The dependent step is still pending until the next wave reconciles it.
      expect(f.dag.get(graph.id, owner)!.nodes[1]!.attempts).toHaveLength(0);
    });

    it("koswork lifecycle: materials -> plan -> approval -> dependent steps -> verified download, including pause/restart/lost start response", async () => {
      const exactReport =
        "# Сверка заказа 00123\nQ1=19700, Q2=1300, итого 21000 [S1]\nИсточник: values.csv, anchor.txt";
      const materials = {
        version: 0,
        instructions:
          "Сложить Q1 и Q2 по строке 00123. Использовать только загруженные исходники и якорную проверку.",
        attachments: [
          { name: "values.csv", content: "ID,Q1,Q2\n00123,19700,1300\n" },
          { name: "anchor.txt", content: "Якорь: 00123 = 21000." }
        ]
      };
      const f = await fixture({
        maxConcurrentWork: 1,
        output: (request) => {
          if (request.task_type === "manager_work_plan")
            return {
              summary: "Проверить расчёт 19700+1300 и подготовить отчёт",
              instructions: "Использовать values.csv и anchor.txt",
              complexity: "simple",
              needs_critic: false,
              requires_external_actions: false
            };
          if (request.task_type === "manager_work_review")
            return { verdict: "PASS", reason: "Проверено по якорю" };
          return { files: [{ name: "report.md", content: exactReport }] };
        }
      });
      f.projects.setMaterials(f.project.id, owner, materials);

      const planNodes: WorkDagNodeInput[] = [
        {
          id: "read",
          title: "Прочитать значения",
          goal: "Прочитать values.csv и anchor.txt",
          depends_on: []
        },
        {
          id: "sum",
          title: "Сложить Q1 и Q2",
          goal: "Проверить 19700+1300=21000",
          depends_on: ["read"]
        },
        {
          id: "report",
          title: "Подготовить отчёт",
          goal: "Собрать отчёт с источниками S1",
          depends_on: ["sum"]
        }
      ];

      // 1) Входные материалы и план: без одобрения ни один dispatch не запускается.
      let graph = f.dag.create(f.project.id, owner, owner, {
        client_request_id: "koswork-lifecycle-v1",
        title: "Сверка заказа 00123",
        nodes: planNodes
      });
      expect(() =>
        f.dag.control(graph.id, owner, {
          version: graph.version,
          action: "run_plan",
          max_model_requests: 9
        })
      ).toThrow("EXPLICIT_RETRY_REQUIRED");
      const callsBeforeApproval = f.calls.length;
      graph = arm(f, graph, 9);
      expect(f.calls).toHaveLength(callsBeforeApproval);
      // Потеря ответа при старте: повтор того же управления на старой версии
      // должен быть отклонён, а не создавать второе разрешение/запуск.
      expect(() =>
        f.dag.control(graph.id, owner, {
          version: graph.version - 1,
          action: "run_plan",
          acknowledge_cost: true,
          max_model_requests: 9
        })
      ).toThrow("STALE_DAG");

      // 2) Первый зависимый шаг завершён, materials pinned в исходном снимке.
      graph = await autoTick(f, graph.id);
      expect(graph.nodes.map((node) => node.status)).toEqual(["completed", "pending", "blocked"]);
      const firstArtifact = graph.nodes[0]!.artifacts[0]!;
      for (const call of f.calls) expect(call.messages[1]!.content).toContain("ID,Q1,Q2");

      // 3) Пауза: очередь держится, модель не вызывается.
      const callsBeforePause = f.calls.length;
      graph = f.dag.control(graph.id, owner, { version: graph.version, action: "pause" });
      expect(graph.mode).toBe("paused");
      expect(f.calls).toHaveLength(callsBeforePause);
      graph = f.dag.control(graph.id, owner, { version: graph.version, action: "resume" });

      // 4) Потеря ответа при старте + рестарт API: нapproved/duplicate dispatch.
      f.dag.advance();
      const admitted = f.store.pending()[0]!;
      expect(admitted.dag_binding?.node_id).toBe("sum");
      const callsBeforeRestart = f.calls.length;
      const restarted = new ManagerWorkCoordinator(f.deps);
      // Имитация потери ответа: повторный вызов recover/advance с тем же чекпоинтом.
      restarted.dag.recoverAutomation();
      restarted.dag.advance();
      restarted.dag.recoverAutomation();
      restarted.dag.advance();
      graph = restarted.dag.get(graph.id, owner)!;
      expect(graph.execution).toMatchObject({
        status: "paused",
        reason: "RESTART_REQUIRES_RESUME"
      });
      expect(graph.nodes[0]!.artifacts[0]!.sha256).toBe(firstArtifact.sha256);
      // Потеря ответа/двойной recover не создали вторую очередь и не дублировали
      // разрешение: ровно один ожидающий child и одно событие разрешения.
      expect(
        f.store
          .list(f.project.id, owner)
          .filter((item) => item.dag_binding?.node_id === "sum" && item.status !== "completed")
          .map((item) => item.id)
      ).toEqual([admitted.id]);
      expect(
        graph.events.filter((event) => event.message.includes("разрешил выполнение плана"))
      ).toHaveLength(1);
      await restarted.execute(admitted.id, owner);
      expect(f.calls).toHaveLength(callsBeforeRestart); // без явного разрешения модель не зовётся

      // 5) Явное продолжение: тот же attempt, без повторного admission.
      graph = restarted.dag.control(graph.id, owner, {
        version: graph.version,
        action: "resume_step",
        node_id: "sum"
      });
      await restarted.execute(admitted.id, owner);
      graph = await autoTick(f, graph.id);
      // After a restart the plan stays paused; one explicit continuation covers
      // the rest of the wave. It does not re-plan or re-admit finished steps.
      graph = restarted.dag.control(graph.id, owner, {
        version: restarted.dag.get(graph.id, owner)!.version,
        action: "run_plan",
        acknowledge_cost: true,
        max_model_requests: 9
      });
      expect(graph.execution).toMatchObject({ status: "running" });
      // The third step is admitted only after the second one is terminal.
      restarted.dag.advance();
      for (const child of f.store.pending()) await restarted.execute(child.id, owner);
      graph = restarted.dag.get(graph.id, owner)!;
      expect(graph.nodes.map((node) => node.status)).toEqual([
        "completed",
        "completed",
        "completed"
      ]);
      expect(graph.nodes[1]!.attempts.map((attempt) => attempt.work_id)).toEqual([admitted.id]);
      expect(graph.nodes[0]!.artifacts[0]!.sha256).toBe(firstArtifact.sha256);
      expect(f.calls.at(-1)!.messages[1]!.content).toContain("anchor.txt");
      expect(f.calls.at(-1)!.messages[1]!.content).not.toContain("Revised");

      // 6) Проверка содержимого и скачивание: байты совпадают с сохранённым артефактом.
      const results = restarted.dag.results(graph.id, owner).files;
      expect(results).toHaveLength(3);
      const report = results.find((file) => file.name === "report.md")!;
      expect(report.content).toContain("19700");
      expect(report.content).toContain("1300");
      expect(report.content).toContain("21000 [S1]");
      expect(createHash("sha256").update(Buffer.from(report.content)).digest("hex")).toBe(
        report.sha256
      );
      const storedArchive = restarted.dag.resultsArchive(graph.id, owner);
      expect(storedArchive.includes(Buffer.from(exactReport))).toBe(true);
      expect(storedArchive.includes(Buffer.from('"complete": true'))).toBe(true);

      const app = buildApp({
        config: f.config,
        database: f.db,
        projectStore: f.projects,
        managerWorkStore: f.store,
        managerWorkCoordinator: restarted
      });
      try {
        const base = "/api/v1/projects/" + f.project.id + "/work-dags/" + graph.id;
        const downloaded = await app.inject({ url: base + "/results.zip" });
        expect(downloaded.statusCode).toBe(200);
        expect(Buffer.from(downloaded.rawPayload)).toEqual(storedArchive);
      } finally {
        await app.close();
      }
    }, 60_000);
  });
});
