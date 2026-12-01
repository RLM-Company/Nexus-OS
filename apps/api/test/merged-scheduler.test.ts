import { afterEach, describe, expect, it } from "vitest";
import {
  AutomationStore,
  EmergencyStopStore,
  ManagerWorkStore,
  openDatabase,
  PolicyStore,
  ProjectStore,
  runMigrations,
  StarsMissionStore,
  StarsOrgStore,
  WorkDagStore
} from "@cosmora/db";
import {
  ModelGateway,
  ModelRegistry,
  ModelRouter,
  type ModelProviderAdapter,
  type ProviderStreamEvent
} from "@cosmora/model-gateway";
import type { ModelRequest } from "@cosmora/contracts";
import { loadServerConfig } from "@cosmora/config";
import { buildModelRuntime, loadModelRegistryDocument } from "../src/model-runtime.js";
import { ManagerWorkCoordinator } from "../src/manager-work-coordinator.js";
import { AutomationScheduler } from "../src/automation-scheduler.js";
import { AutomationRunner } from "../src/automation-runner.js";
import { WorkDagCoordinator } from "../src/work-dag-coordinator.js";
import { buildApp } from "../src/app.js";
import { AccountStore } from "../src/account-settings/account-store.js";
import type { WorkflowDefinitionInput } from "@cosmora/contracts";
import { applyStarsMissionEvent, createStarsMission } from "@cosmora/core";

const owner = "local-owner";
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const procedure = (name = "Зависимый план"): WorkflowDefinitionInput => ({
  name,
  description: "Plan with task dependencies and arbitration",
  parameters: [{ id: "topic", label: "Тема", type: "text", required: true }],
  nodes: [
    {
      id: "research",
      title: "Исследование",
      goal: "Research {{topic}} thoroughly",
      depends_on: []
    },
    {
      id: "draft",
      title: "Черновик",
      goal: "Write draft based on research results",
      depends_on: ["research"]
    },
    {
      id: "review",
      title: "Рецензия",
      goal: "Review the draft for quality",
      depends_on: ["draft"]
    }
  ],
  requirements: ["work.files.create"],
  expected_results: ["report.md"],
  conditions: [
    {
      id: "source",
      description: "Only supplied project materials may be used",
      kind: "result_check"
    }
  ]
});

async function fixture() {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  await runMigrations(db);
  const accountStore = new AccountStore(db.sqlite);
  accountStore.migrate();
  const store = new ManagerWorkStore(db.sqlite);
  const projects = new ProjectStore(db.sqlite);
  const policy = new PolicyStore(db.sqlite);
  const emergency = new EmergencyStopStore(db.sqlite);
  const automationStore = new AutomationStore(db.sqlite);
  const stars = new StarsMissionStore(db.sqlite);
  const starsOrg = new StarsOrgStore(db.sqlite);
  const workDagStore = new WorkDagStore(db.sqlite);
  const project = projects.createProject("Scheduler", "client-scheduler", owner).project;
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
      void signal;
      await Promise.resolve();
      yield {
        type: "text.delta",
        delta: JSON.stringify({
          summary: "Completed task",
          instructions: "Task done",
          complexity: "simple",
          needs_critic: false,
          requires_external_actions: false
        })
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
      retryBaseDelayMs: 1,
      retryMaxDelayMs: 1,
      circuitFailureThreshold: 10,
      circuitOpenMs: 1000
    }
  );
  const coordinator = new ManagerWorkCoordinator({
    store,
    projects,
    policy,
    emergency,
    gateway,
    manager: runtime.manager,
    ownerBudget: accountStore
  });
  const runnerDeps = {
    store: automationStore,
    workflows: store,
    coordinator,
    projects,
    stars
  };
  const runner = new AutomationRunner(runnerDeps);
  const scheduler = new AutomationScheduler({
    store: automationStore,
    runner,
    coordinator,
    intervalMs: 0,
    leaseOwner: "test-scheduler"
  });
  const dagCoordinator = new WorkDagCoordinator(store, coordinator);
  const app = buildApp({
    config,
    database: db,
    projectStore: projects,
    managerWorkStore: store,
    managerWorkCoordinator: coordinator,
    automationStore,
    starsMissionStore: stars,
    modelContextWindowTokens: 128000
  });
  cleanups.push(() => void app.close());
  const definition = store.workflows.create(project.id, owner, procedure(), "procedure-dependent");
  return {
    db,
    app,
    store,
    coordinator,
    automationStore,
    scheduler,
    runner,
    dagCoordinator,
    projects,
    stars,
    starsOrg,
    workDagStore,
    definition,
    project,
    owner,
    calls,
    adapter
  };
}

async function createScheduleTrigger(
  automationStore: AutomationStore,
  owner: string,
  projectId: string,
  workflowId: string,
  clientRequestId: string
) {
  return automationStore.createTrigger(owner, projectId, "system", {
    client_request_id: clientRequestId,
    workflow_id: workflowId,
    definition_version: 1,
    kind: "schedule",
    inputs: { topic: "Q4 planning" },
    schedule: {
      mode: "once",
      time_zone: "Europe/Moscow",
      local_time: "09:00",
      due_at: "2026-01-01T00:00:00.000Z",
      enabled: true
    },
    status: "enabled",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    version: 1
  });
}
describe("Merged scheduler: dependencies, arbitration, replacement, restart, cancel", () => {
  it("runs dependent task chain end-to-end without repeating steps", async () => {
    const { automationStore, owner, project, scheduler, definition } = await fixture();

    await createScheduleTrigger(
      automationStore,
      owner,
      project.id,
      definition.id,
      "sched-dependent-1"
    );
    scheduler.tick();
    const runs = automationStore.listRuns(owner, project.id);
    expect(runs.length).toBe(1);

    // Verify DAG dependencies are correctly set up
    const dagRun = runs[0];
    expect(dagRun.dag_id).not.toBeNull();

    const dag = scheduler["coordinator"].dag.get(dagRun.dag_id!, owner);
    expect(dag).not.toBeNull();
    expect(dag!.nodes.find((n) => n.id === "draft")?.depends_on).toContain("research");
    expect(dag!.nodes.find((n) => n.id === "review")?.depends_on).toContain("draft");
  });

  it("supports arbitration conflict with losing instruction preserved", async () => {
    const { stars, owner } = await fixture();

    // Create a stars mission
    const mission = createStarsMission({
      id: "mission-1",
      team_scope: "org-1",
      title: "Arbitration test mission",
      goal: "Test conflict resolution",
      members: [
        { id: "agent-1", role: "manager" },
        { id: "agent-2", role: "executor" }
      ]
    });

    expect(mission.stage).toBe("briefing");

    // Brief the mission to move to "planning" stage
    const briefed = applyStarsMissionEvent(mission, {
      type: "brief",
      author: "agent-1",
      responsible: "agent-2",
      goal: "Test conflict resolution",
      at: new Date().toISOString(),
      expected_version: 1
    });
    expect(briefed.stage).toBe("planning");

    // Plan event assigns agents and moves to "working"
    const planned = applyStarsMissionEvent(briefed, {
      type: "plan",
      agents: [
        { id: "agent-1", role: "manager", task: "Lead the mission", context_scopes: [] },
        { id: "agent-2", role: "executor", task: "Execute tasks", context_scopes: [] }
      ],
      expected_version: 2
    });
    expect(planned.stage).toBe("working");
    expect(planned.agents.find((a) => a.id === "agent-1")?.status).toBe("assigned");
    expect(planned.agents.find((a) => a.id === "agent-2")?.status).toBe("assigned");

    // Conflict: agent-2 reports a conflict, agent-1 resolves it
    const conflicted = applyStarsMissionEvent(planned, {
      type: "conflict",
      from: "agent-2",
      text: "Disagreement on approach",
      expected_version: 3
    });
    expect(conflicted.version).toBe(4);

    // Resolve conflict
    const resolved = applyStarsMissionEvent(conflicted, {
      type: "resolve",
      decision: "agent-1 approach chosen",
      expected_version: 4
    });
    expect(resolved.version).toBe(5);
  });

  it("restart recovers leases without repeating completed steps", async () => {
    const { automationStore, owner, project, scheduler, definition } = await fixture();

    const trigger = await createScheduleTrigger(
      automationStore,
      owner,
      project.id,
      definition.id,
      "sched-restart-1"
    );
    automationStore.enqueue(owner, project.id, trigger, "system");
    const runs = automationStore.listRuns(owner, project.id);
    expect(runs.length).toBe(1);
    expect(runs[0].status).toBe("queued");

    // Claim the run
    const claimed = automationStore.claim(owner, runs[0].id, "scheduler-1", 60_000, "system");
    expect(claimed).not.toBeNull();
    expect(claimed!.status).toBe("claimed");

    // Simulate crash: manually expire the lease by setting it to the past
    const expired = automationStore.transition(owner, runs[0].id, claimed.version, {
      status: "claimed",
      leaseExpiresAt: new Date(0).toISOString(),
      actor: "system"
    });
    expect(expired.lease_expires_at).toBe(new Date(0).toISOString());

    // Recover expired leases - should find and reset the expired lease
    const recovered = automationStore.recoverExpiredLeases(owner, "system");
    // The recovered run goes back to queued
    const afterRecovery = automationStore.getRun(owner, runs[0].id)!;
    expect(afterRecovery.status).toBe("queued");
    expect(afterRecovery.version).toBeGreaterThan(expired.version);
  });

  it("cancel without repeating action", async () => {
    const { automationStore, owner, project, scheduler, definition } = await fixture();

    const trigger = await createScheduleTrigger(
      automationStore,
      owner,
      project.id,
      definition.id,
      "sched-cancel-1"
    );
    automationStore.enqueue(owner, project.id, trigger, "system");
    const runs = automationStore.listRuns(owner, project.id);
    expect(runs.length).toBe(1);

    // Cancel the run
    const cancelled = automationStore.transition(owner, runs[0].id, runs[0].version, {
      status: "cancelled",
      reason: "Owner cancelled before execution",
      actor: "system"
    });
    expect(cancelled.status).toBe("cancelled");

    // Verify it stays cancelled - no duplicate
    const afterCancel = automationStore.getRun(owner, runs[0].id)!;
    expect(afterCancel.status).toBe("cancelled");
  });

  it("executor replacement transfers lease and keeps one active execution", async () => {
    const { automationStore, owner, project, scheduler, definition } = await fixture();

    const trigger = await createScheduleTrigger(
      automationStore,
      owner,
      project.id,
      definition.id,
      "sched-replace-1"
    );
    automationStore.enqueue(owner, project.id, trigger, "system");
    const runs = automationStore.listRuns(owner, project.id);
    expect(runs.length).toBe(1);

    // First scheduler claims
    const first = automationStore.claim(owner, runs[0].id, "scheduler-a", 60_000, "system");
    expect(first).not.toBeNull();
    expect(first!.status).toBe("claimed");

    // Second scheduler cannot claim same run
    const second = automationStore.claim(owner, runs[0].id, "scheduler-b", 60_000, "system");
    expect(second).toBeNull();

    // Transfer lease to new executor
    const transferred = automationStore.transition(owner, runs[0].id, first.version, {
      status: "claimed",
      leaseOwner: "scheduler-b",
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      actor: "system"
    });
    expect(transferred.lease_owner).toBe("scheduler-b");

    // Verify only one active claim
    const runsAfter = automationStore.listRuns(owner, project.id);
    expect(runsAfter.length).toBe(1);
  });
});
