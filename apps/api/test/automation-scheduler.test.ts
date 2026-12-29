import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AutomationStore,
  GeneralChatStore,
  ScheduledDispatchStore,
  EmergencyStopStore,
  ManagerWorkStore,
  openDatabase,
  PolicyStore,
  ProjectStore,
  runMigrations,
  StarsMissionStore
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
import { buildApp } from "../src/app.js";
import { AccountStore } from "../src/account-settings/account-store.js";
import type { WorkflowDefinitionInput } from "@cosmora/contracts";

const owner = "local-owner";
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const procedure = (name = "Автоотчёт"): WorkflowDefinitionInput => ({
  name,
  description: "Scheduled report from allowed project files",
  parameters: [{ id: "topic", label: "Тема", type: "text", required: true }],
  nodes: [
    {
      id: "report",
      title: "Подготовить отчёт",
      goal: "Create report.md about {{topic}}. Use only supplied project files.",
      depends_on: []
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

async function fixture(options: { procedure?: WorkflowDefinitionInput } = {}) {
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
  const schedules = new ScheduledDispatchStore(db.sqlite);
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
        delta: JSON.stringify(
          request.task_type === "manager_work_plan"
            ? {
                summary: "Create the report",
                instructions: "Create report.md",
                complexity: "simple",
                needs_critic: false,
                requires_external_actions: false
              }
            : request.task_type === "manager_work_review"
              ? { verdict: "PASS", reason: "Fixture review" }
              : {
                  files: [
                    JSON.stringify(request).includes("summary.md")
                      ? { name: "summary.md", content: "# Summary\nTrusted result" }
                      : { name: "report.md", content: "# Report\nTrusted result" }
                  ]
                }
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
  const coordinatorDeps = {
    store,
    projects,
    policy,
    emergency,
    gateway,
    manager: runtime.manager,
    ownerBudget: accountStore
  };
  const { AutomationRunner } = await import("../src/automation-runner.js");
  const runner = new AutomationRunner(runnerDeps);
  const scheduler = new AutomationScheduler({
    ...runnerDeps,
    runner,
    intervalMs: 50,
    scheduledStars: { schedules, missions: stars },
    leaseOwner: "automation-test"
  });
  const app = buildApp({
    config,
    database: db,
    projectStore: projects,
    managerWorkStore: store,
    managerWorkCoordinator: coordinator,
    automationStore,
    starsMissionStore: stars,
    generalChatStore: new GeneralChatStore(db.sqlite),
    scheduledDispatchStore: schedules,
    modelContextWindowTokens: 128000
  });
  cleanups.push(() => void app.close());
  const definition = store.workflows.create(
    project.id,
    owner,
    options.procedure ?? procedure(),
    "procedure-sched"
  );
  return {
    db,
    app,
    store,
    coordinator,
    automationStore,
    stars,
    schedules,
    projects,
    project,
    definition,
    scheduler,
    runner,
    calls,
    config,
    deps: coordinatorDeps
  };
}

const waitUntil = async (check: () => boolean, timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Condition not met within timeout");
};

const pastOnce = (minutesAgo = 1) => ({
  mode: "once" as const,
  time_zone: "Europe/Moscow",
  local_time: "09:00",
  due_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  enabled: true
});

describe("Server-driven automation scheduler", () => {
  it("creates independent due Stars drafts, respects cancellation and skips missed repeats without model calls", async () => {
    const f = await fixture();
    const otherOwner = "other-stars-owner";
    const other = f.projects.createProject("Other Stars", "other-stars", otherOwner).project.id;
    const past = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const add = (
      name: string,
      ownerId: string,
      projectId: string,
      mode: "once" | "daily" = "once"
    ) =>
      f.schedules.create({
        ownerId,
        projectId,
        chatId: null,
        clientRequestId: name,
        kind: "team_task",
        mode,
        dueAt: past,
        payload: { text: name }
      });
    const once = add("Отчёт команды A", owner, f.project.id);
    const daily = add("Отчёт команды B", otherOwner, other, "daily");
    const cancelled = add("Отменённая задача", owner, f.project.id);
    expect(f.schedules.cancel(cancelled.id, owner)).toBe(true);
    f.scheduler.start();
    try {
      await waitUntil(
        () => f.stars.list(otherOwner).length === 1 && f.stars.list(owner).length === 1
      );
    } finally {
      await f.scheduler.stop();
    }
    const a = f.stars.list(owner);
    const b = f.stars.list(otherOwner);
    expect(a).toMatchObject([
      { team_scope: f.project.id, goal: "Отчёт команды A", stage: "briefing" }
    ]);
    expect(b).toMatchObject([{ team_scope: other, goal: "Отчёт команды B", stage: "briefing" }]);
    expect((await f.app.inject("/api/v1/stars/missions/" + b[0]!.id)).statusCode).toBe(404);
    expect(f.schedules.get(once.id, owner)?.status).toBe("dispatched");
    const next = f.schedules.get(daily.id, otherOwner)!;
    expect(next.status).toBe("scheduled");
    expect(Date.parse(next.due_at)).toBeGreaterThan(Date.now());
    const restarted = new AutomationScheduler({
      store: f.automationStore,
      coordinator: f.coordinator,
      runner: f.runner,
      scheduledStars: { schedules: f.schedules, missions: f.stars },
      now: () => next.due_at,
      intervalMs: 0
    });
    restarted.start();
    expect(restarted.running).toBe(false);
    expect(restarted.tick().collected).toBe(1);
    expect(restarted.tick().collected).toBe(0);
    expect(f.stars.list(otherOwner)).toHaveLength(2);
    expect(f.stars.list(owner)).toEqual(a);
    expect(f.store.list(f.project.id, owner)).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it("runs a due procedure end-to-end without any manual tick and produces a downloadable file", async () => {
    const f = await fixture();
    f.coordinator.start();
    cleanups.push(() => void f.coordinator.stop());
    f.scheduler.start();
    cleanups.push(() => void f.scheduler.stop());
    const created = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/triggers",
      payload: {
        client_request_id: "sched-once",
        project_id: f.project.id,
        workflow_id: f.definition.id,
        definition_version: 1,
        kind: "schedule",
        inputs: { topic: "Trusted topic" },
        schedule: pastOnce()
      }
    });
    expect(created.statusCode).toBe(201);
    // No manual tick: the server loop collects, claims, arms and executes.
    await waitUntil(() => f.automationStore.listRuns(owner).some((r) => r.status === "succeeded"));
    const run = f.automationStore.listRuns(owner)[0]!;
    expect(run.dag_id).toBeTruthy();
    const archive = await f.app.inject({
      method: "GET",
      url: `/api/v1/projects/${f.project.id}/work-dags/${run.dag_id}/results.zip`
    });
    expect(archive.statusCode).toBe(200);
    expect(archive.rawPayload.length).toBeGreaterThan(0);
    expect(archive.rawPayload.includes(Buffer.from("report.md"))).toBe(true);
  });

  it("never duplicates a run on repeated ticks or repeated schedules", async () => {
    const f = await fixture();
    f.coordinator.start();
    cleanups.push(() => void f.coordinator.stop());
    f.scheduler.start();
    cleanups.push(() => void f.scheduler.stop());
    const created = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/triggers",
      payload: {
        client_request_id: "sched-dedupe",
        project_id: f.project.id,
        workflow_id: f.definition.id,
        definition_version: 1,
        kind: "schedule",
        inputs: { topic: "T" },
        schedule: pastOnce()
      }
    });
    expect(created.statusCode).toBe(201);
    await waitUntil(() => f.automationStore.listRuns(owner).some((r) => r.status === "succeeded"));
    const callsAfterRun = f.calls.length;
    const before = f.automationStore.listRuns(owner).length;
    f.scheduler.tick();
    f.scheduler.tick();
    expect(f.automationStore.listRuns(owner).length).toBe(before);
    expect(f.calls.length).toBe(callsAfterRun);
    const dagCount = f.store.dag.list(f.project.id, owner).length;
    expect(dagCount).toBe(1);
  });

  it("keeps two schedulers on one queue from double-claiming or double-running", async () => {
    const f = await fixture();
    const { AutomationRunner } = await import("../src/automation-runner.js");
    const secondScheduler = new AutomationScheduler({
      store: f.automationStore,
      runner: new AutomationRunner({
        store: f.automationStore,
        workflows: f.store,
        coordinator: f.coordinator,
        projects: f.projects,
        stars: f.stars
      }),
      coordinator: f.coordinator,
      intervalMs: 50,
      leaseOwner: "automation-second"
    });
    f.coordinator.start();
    cleanups.push(() => void f.coordinator.stop());
    f.scheduler.start();
    secondScheduler.start();
    cleanups.push(() => void f.scheduler.stop());
    cleanups.push(() => void secondScheduler.stop());
    const created = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/triggers",
      payload: {
        client_request_id: "sched-two-workers",
        project_id: f.project.id,
        workflow_id: f.definition.id,
        definition_version: 1,
        kind: "schedule",
        inputs: { topic: "T" },
        schedule: pastOnce()
      }
    });
    expect(created.statusCode).toBe(201);
    await waitUntil(() => f.automationStore.listRuns(owner).some((r) => r.status === "succeeded"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(f.automationStore.listRuns(owner)).toHaveLength(1);
    expect(f.store.dag.list(f.project.id, owner)).toHaveLength(1);
    // One node: plan + work (critic disabled in the fixture) and nothing re-run.
    const workCalls = f.calls.filter((c) => c.task_type !== "manager_work_plan");
    expect(workCalls.length).toBeLessThanOrEqual(2);
  });

  it("resumes a mid-run process restart on the same plan without repeating completed steps", async () => {
    const twoNode = procedure("Двухшаговая процедура");
    twoNode.nodes = [
      { ...twoNode.nodes[0]!, id: "report" },
      {
        id: "summary",
        title: "Свести итог",
        goal: "Create summary.md based on report.md.",
        depends_on: ["report"]
      }
    ];
    twoNode.expected_results = ["report.md", "summary.md"];
    const f = await fixture({ procedure: twoNode });
    const created = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/triggers",
      payload: {
        client_request_id: "sched-restart",
        project_id: f.project.id,
        workflow_id: f.definition.id,
        definition_version: 1,
        kind: "schedule",
        inputs: { topic: "T" },
        schedule: pastOnce()
      }
    });
    expect(created.statusCode).toBe(201);
    // First "process": collect, start, admit and complete step one, then crash.
    f.scheduler.tick();
    const run1 = f.automationStore.listRuns(owner)[0]!;
    expect(run1.status).toBe("running");
    expect(run1.dag_id).toBeTruthy();
    f.coordinator.dag.advance();
    const firstChild = f.store.pending()[0]!;
    await f.coordinator.execute(firstChild.id, owner);
    const graph1 = f.coordinator.dag.get(run1.dag_id!, owner)!;
    expect(graph1.nodes[0]!.status).toBe("completed");
    const completedWorkId = graph1.nodes[0]!.attempts[0]!.work_id;
    const callsAfterStepOne = f.calls.length;
    // Crash: the process dies with the lease outstanding and step two unadmitted.
    f.db.sqlite
      .prepare("UPDATE automation_runs SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE id=?")
      .run(run1.id);
    // Second process: fresh coordinator, canonical restart recovery, same stores.
    const coordinator2 = new ManagerWorkCoordinator(f.deps);
    const { AutomationRunner: Runner2 } = await import("../src/automation-runner.js");
    const scheduler2 = new AutomationScheduler({
      store: f.automationStore,
      runner: new Runner2({
        store: f.automationStore,
        workflows: f.store,
        coordinator: coordinator2,
        projects: f.projects,
        stars: f.stars
      }),
      coordinator: coordinator2,
      intervalMs: 50,
      leaseOwner: "automation-restarted"
    });
    coordinator2.dag.recoverAutomation();
    scheduler2.tick();
    const run2 = f.automationStore.getRun(owner, run1.id)!;
    expect(run2.status).toBe("running");
    expect(run2.dag_id).toBe(run1.dag_id);
    coordinator2.dag.advance();
    const secondChild = f.store.pending()[0]!;
    expect(secondChild.id).not.toBe(firstChild.id);
    await coordinator2.execute(secondChild.id, owner);
    scheduler2.tick();
    const finalRun = f.automationStore.getRun(owner, run1.id)!;
    expect(finalRun.status).toBe("succeeded");
    const graph2 = f.store.dag.get(run1.dag_id!, owner)!;
    expect(graph2.nodes[0]!.status).toBe("completed");
    expect(graph2.nodes[0]!.attempts[0]!.work_id).toBe(completedWorkId);
    expect(graph2.nodes[1]!.status).toBe("completed");
    expect(f.store.dag.list(f.project.id, owner)).toHaveLength(1);
    // Completed step one was never re-executed: post-restart calls only touch
    // the summary step; the report goal never reappears after the crash.
    expect(f.calls.length).toBeGreaterThan(callsAfterStepOne);
    const postRestart = f.calls.slice(callsAfterStepOne);
    expect(postRestart.filter((c) => JSON.stringify(c).includes("report.md about"))).toHaveLength(
      0
    );
    expect(postRestart.length).toBeGreaterThan(0);
  });

  it("stops collecting and starting when the owner is fenced, and never runs a cancelled run", async () => {
    const f = await fixture();
    const created = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/triggers",
      payload: {
        client_request_id: "sched-fence",
        project_id: f.project.id,
        workflow_id: f.definition.id,
        definition_version: 1,
        kind: "schedule",
        inputs: { topic: "T" },
        schedule: pastOnce()
      }
    });
    expect(created.statusCode).toBe(201);
    const triggerId = created.json<{ id: string }>().id;
    // Cancel the next operation before the tick: a paused trigger collects nothing.
    await f.app.inject({
      method: "POST",
      url: `/api/v1/automation/triggers/${triggerId}`,
      payload: { expected_version: 1, status: "paused" }
    });
    const ticked = f.scheduler.tick();
    expect(ticked.collected).toBe(0);
    expect(f.automationStore.listRuns(owner)).toHaveLength(0);
    // Re-enable and revoke write access (privacy fence): the tick must refuse
    // to collect or claim — no partial execution, error recorded, no run.
    await f.app.inject({
      method: "POST",
      url: `/api/v1/automation/triggers/${triggerId}`,
      payload: { expected_version: 2, status: "enabled" }
    });
    const workStore = f.store;
    const epoch = workStore.fenceOwner(owner);
    const fenced = f.scheduler.tick();
    expect(fenced.collected).toBe(0);
    expect(fenced.errors.some((e) => e.includes("OWNER_DATA_FENCED"))).toBe(true);
    expect(f.automationStore.listRuns(owner)).toHaveLength(0);
    // Permission restored: the same procedure runs without any manual step.
    workStore.releaseOwnerFence(owner, epoch);
    const restored = f.scheduler.tick();
    expect(restored.collected).toBe(1);
    expect(f.automationStore.listRuns(owner)).toHaveLength(1);
  });

  it("runs a confirmation gate through the scheduler loop without auto-confirming", async () => {
    const withConfirm = procedure("Публикация с подтверждением");
    withConfirm.confirmations = [
      {
        id: "publish-approval",
        node_id: "report",
        description: "Approve external publication",
        external_action: "publish report.md"
      }
    ];
    const f = await fixture({ procedure: withConfirm });
    f.coordinator.start();
    cleanups.push(() => void f.coordinator.stop());
    f.scheduler.start();
    cleanups.push(() => void f.scheduler.stop());
    const created = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/triggers",
      payload: {
        client_request_id: "sched-confirm",
        project_id: f.project.id,
        workflow_id: f.definition.id,
        definition_version: 1,
        kind: "schedule",
        inputs: { topic: "T" },
        schedule: pastOnce()
      }
    });
    expect(created.statusCode).toBe(201);
    const ticked = f.scheduler.tick();
    expect(ticked.started).toBe(1);
    const run = f.automationStore.listRuns(owner)[0]!;
    expect(run.status).toBe("awaiting_confirmation");
    // Repeated ticks must not confirm or execute by themselves.
    f.scheduler.tick();
    f.scheduler.tick();
    expect(f.automationStore.getRun(owner, run.id)!.status).toBe("awaiting_confirmation");
    expect(f.calls).toHaveLength(0);
    // Owner confirms; the next tick continues the same run to completion.
    const confirmed = await f.app.inject({
      method: "POST",
      url: `/api/v1/automation/runs/${run.id}/control`,
      payload: { expected_version: run.version + 1, action: "confirm" }
    });
    expect(confirmed.statusCode).toBe(200);
    expect(f.automationStore.getRun(owner, run.id)!.status).toBe("queued");
    f.scheduler.tick();
    expect(f.automationStore.getRun(owner, run.id)!.status).toBe("running");
    await waitUntil(() => f.automationStore.getRun(owner, run.id)!.status === "succeeded");
    expect(f.calls.length).toBeGreaterThan(0);
  });

  it("reports an inactive project without leaving a claimed lease or arming Stars", async () => {
    const f = await fixture();
    const draft = f.projects.createEmptyProject(crypto.randomUUID(), "Draft", owner);
    const definition = f.store.workflows.create(draft.id, owner, procedure(), "draft-workflow");
    const trigger = f.automationStore.createTrigger(owner, draft.id, owner, {
      client_request_id: "draft-trigger",
      workflow_id: definition.id,
      definition_version: 1,
      kind: "manual",
      inputs: { topic: "Draft" }
    });
    const enabled = f.automationStore.setStarsHandoff(owner, trigger.id, trigger.version, true);
    const queued = f.automationStore.enqueue(owner, draft.id, enabled, owner);
    f.scheduler.tick();
    f.scheduler.tick();
    const result = f.automationStore.getRun(owner, queued.id);
    expect(result).toMatchObject({ status: "failed", error_code: "PROJECT_INACTIVE" });
    expect(result?.lease_owner).toBeUndefined();
    expect(result?.dag_id).toBeUndefined();
    expect(f.stars.list(owner)).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it("hands a preapproved connector event to one dormant Stars mission after verified Work results", async () => {
    const f = await fixture();
    const event = {
      source: "files",
      event_type: "file.updated",
      event_id: "report-42",
      bindings: { topic: "Event topic" }
    };
    const payload = {
      client_request_id: "preapprove-event",
      project_id: f.project.id,
      workflow_id: f.definition.id,
      definition_version: 1,
      kind: "event",
      version_policy: "pinned",
      inputs: event.bindings,
      event
    };
    const made = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/triggers",
      payload
    });
    expect(made.statusCode, made.body).toBe(201);
    const trigger = made.json<{ id: string; version: number }>();
    const grant = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/triggers/" + trigger.id + "/stars-handoff",
      payload: { enabled: true, expected_version: trigger.version }
    });
    expect(grant.statusCode, grant.body).toBe(200);
    const deliver = () =>
      f.app.inject({
        method: "POST",
        url: "/api/v1/automation/events",
        payload: {
          client_request_id: "delivery-42",
          project_id: f.project.id,
          workflow_id: f.definition.id,
          definition_version: 1,
          ...event
        }
      });
    const received = await deliver();
    expect(received.statusCode, received.body).toBe(201);
    expect(f.stars.list(owner)).toHaveLength(0);
    f.coordinator.start();
    cleanups.push(() => void f.coordinator.stop());
    f.scheduler.start();
    cleanups.push(() => void f.scheduler.stop());
    await waitUntil(() => f.automationStore.listRuns(owner)[0]?.status === "succeeded");
    const run = f.automationStore.listRuns(owner)[0]!;
    expect(run.stars_mission_id).toBe("mission-work-" + run.id);
    const draft = f.stars.list(owner)[0]!;
    expect(draft.goal).toContain("report.md");
    expect(draft.goal).not.toContain("Event topic");
    expect(draft.execution).toBeUndefined();
    expect(draft.team_scope).toBe(f.project.id);
    expect((await deliver()).statusCode).toBe(200);
    f.runner.reconcile(owner, run.id);
    expect(f.stars.list(owner)).toHaveLength(1);
    expect(f.automationStore.listRuns(owner)).toHaveLength(1);
  });

  it("records a connector event once: a repeated event never creates a second run", async () => {
    const f = await fixture();
    const body = {
      client_request_id: "evt-1",
      project_id: f.project.id,
      workflow_id: f.definition.id,
      definition_version: 1,
      source: "harness3",
      event_type: "file.updated",
      event_id: "stable-file-1",
      bindings: { topic: "Event topic" }
    };
    const first = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/events",
      payload: body
    });
    expect(first.statusCode).toBe(201);
    expect(first.json<{ dedupe: boolean }>().dedupe).toBe(false);
    const repeat = await f.app.inject({
      method: "POST",
      url: "/api/v1/automation/events",
      payload: body
    });
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json<{ dedupe: boolean }>().dedupe).toBe(true);
    // The scheduler starts the saved run exactly once; a repeated tick is a no-op.
    f.scheduler.tick();
    f.scheduler.tick();
    const runs = f.automationStore.listRuns(owner);
    expect(runs).toHaveLength(1);
    const receipts = f.automationStore.listEventReceipts(owner);
    expect(receipts).toHaveLength(1);
  });
});

describe("scheduler drain and bounded process diagnostics", () => {
  it("awaits the accepted observation without overlapping or admitting ticks after stop", async () => {
    const f = await fixture();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const observe = vi.fn(() => held);
    const scheduler = new AutomationScheduler({
      store: f.automationStore,
      coordinator: f.coordinator,
      runner: f.runner,
      externalTick: observe,
      intervalMs: 60000
    });
    scheduler.start();
    scheduler.tickSafely();
    scheduler.tickSafely();
    await Promise.resolve();
    expect(observe).toHaveBeenCalledTimes(1);
    let stopped = false;
    const drain = scheduler.stop().then(() => {
      stopped = true;
    });
    scheduler.tickSafely();
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(scheduler.diagnostics()).toMatchObject({
      ticks_started: 1,
      ticks_finished: 0,
      overlap_skipped: 1,
      in_flight: true
    });
    release();
    await drain;
    expect(scheduler.diagnostics()).toMatchObject({
      ticks_started: 1,
      ticks_finished: 1,
      failed_ticks: 0,
      in_flight: false
    });
    expect(scheduler.diagnostics().last_duration_ms).toBeGreaterThanOrEqual(0);
    expect(observe).toHaveBeenCalledTimes(1);
  });

  it("recovers its local tick guard after synchronous and asynchronous observer failures", async () => {
    const f = await fixture();
    const observe = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => {
        throw Error("synthetic private failure");
      })
      .mockRejectedValueOnce(Error("synthetic private rejection"))
      .mockResolvedValue(undefined);
    const scheduler = new AutomationScheduler({
      store: f.automationStore,
      coordinator: f.coordinator,
      runner: f.runner,
      externalTick: observe,
      intervalMs: 60000
    });
    for (let i = 0; i < 3; i++) {
      scheduler.start();
      scheduler.tickSafely();
      await scheduler.stop();
    }
    expect(observe).toHaveBeenCalledTimes(3);
    const diagnostics = scheduler.diagnostics();
    expect(diagnostics).toMatchObject({
      ticks_started: 3,
      ticks_finished: 3,
      failed_ticks: 2,
      overlap_skipped: 0,
      in_flight: false
    });
    expect(JSON.stringify(diagnostics)).not.toContain("private");
  });
});
