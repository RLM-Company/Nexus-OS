import { randomUUID } from "node:crypto";
import {
  openDatabase,
  ProjectStore,
  runMigrations,
  StarsMissionStore,
  StarsOrgStore,
  WorkDagStore
} from "@cosmora/db";
import { afterEach, describe, expect, it } from "vitest";
import {
  nextStarsManagerStep,
  recoveryScope,
  type StarsManagerSnapshot
} from "../src/stars-manager-orchestrator.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const owner = "stars-owner";

const setup = async () => {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite);
  const project = projects.createProject("Stars 03", randomUUID(), owner).project.id;
  const missions = new StarsMissionStore(db.sqlite);
  const org = new StarsOrgStore(db.sqlite);
  const dag = new WorkDagStore(db.sqlite);
  const at = "2026-12-08T00:00:00.000Z";
  const node = (
    id: string,
    role: string,
    manager_id: string | null,
    zones: string[],
    projectIds: string[]
  ) => ({
    id,
    role,
    manager_id,
    responsibility_zones: zones,
    project_ids: projectIds,
    status: "active",
    effective_from: at
  });
  org.save(
    {
      team_scope: "stars-03",
      version: 1,
      nodes: [
        node("chief", "chief", null, ["plan", "review"], []),
        node("sub-a", "submanager", "chief", ["research"], [project]),
        node("senior", "senior", "chief", ["review"], []),
        node("ex-a", "executor", "sub-a", ["research"], []),
        node("ex-b", "executor", "sub-a", ["delivery"], [])
      ],
      checksum: "c".repeat(64)
    } as never,
    owner,
    0
  );
  return { db, project, missions, org, dag };
};

const snapshotOf = (
  mission: NonNullable<ReturnType<StarsMissionStore["get"]>>,
  graph: ReturnType<WorkDagStore["get"]>
): StarsManagerSnapshot => ({
  mission: {
    id: mission.id,
    stage: typeof mission.stage === "string" ? mission.stage : "working",
    version: Number(mission.version ?? 1),
    brief: mission.brief ?? null,
    agents: Array.isArray(mission.agents)
      ? (mission.agents as StarsManagerSnapshot["mission"]["agents"])
      : [],
    results: Array.isArray(mission.results)
      ? (mission.results as StarsManagerSnapshot["mission"]["results"])
      : [],
    verification: []
  },
  graph: graph
    ? {
        nodes: graph.nodes.map((node) => ({
          id: node.id,
          status: node.status,
          attempts: node.attempts.map((attempt) => ({ repair: attempt.repair })),
          blocked_reason: node.blocked_reason
        }))
      }
    : null
});

describe("Stars 03 manager orchestration through real stores", () => {
  it("runs a brief to a durable result, then handles a brief change without replaying completed work", async () => {
    const { project, missions, dag } = await setup();
    const created = missions.save(
      {
        id: randomUUID(),
        team_scope: "stars-03",
        version: 1,
        goal: "Подготовить смету",
        brief: { goal: "Подготовить смету", criteria: ["файл создан", "сумма проверена"] },
        stage: "briefing",
        agents: [],
        dependencies: {},
        messages: [],
        results: [],
        combined_result: null,
        accepted_by_human: null
      },
      owner,
      0
    );
    const graph = dag.create(project, owner, owner, {
      client_request_id: randomUUID(),
      title: "Смета",
      nodes: [
        {
          id: "research",
          title: "Смета",
          goal: "Create summary.md",
          depends_on: [],
          requires_critic: false
        }
      ]
    });
    expect(graph.nodes[0]!.status).toBe("pending");

    const planned = nextStarsManagerStep(snapshotOf(created, graph));
    expect(planned.action.type).toBe("run");
    if (planned.action.type === "run") expect(planned.action.nodes).toEqual(["research"]);

    // A real manager crash loses only in-memory cursors. The persisted mission
    // and DAG yield the same decision and the same cursor on resume.
    const resumed = nextStarsManagerStep(
      snapshotOf(missions.get(created.id, owner)!, dag.get(graph.id, owner))
    );
    expect(resumed.cursor).toBe(planned.cursor);

    const changed = missions.save(
      { ...created, version: created.version + 1, brief: { goal: "Смета с контролем суммы" } },
      owner,
      created.version
    );
    const replan = nextStarsManagerStep(snapshotOf(changed, dag.get(graph.id, owner)));
    expect(replan.action.type).toBe("run");
    expect(recoveryScope(snapshotOf(changed, dag.get(graph.id, owner)))).toEqual(["research"]);
  });

  it("keeps completed work when a critic rejects one step and replaces a repeatedly failing executor", async () => {
    const { project, missions, dag } = await setup();
    const mission = missions.save(
      {
        id: randomUUID(),
        team_scope: "stars-03",
        version: 1,
        goal: "Сравнить поставщиков",
        brief: { goal: "Сравнить", criteria: ["csv"] },
        stage: "working",
        agents: [
          { id: "ex-a", role: "executor", task: "research", status: "assigned", replaced_by: null },
          { id: "ex-b", role: "executor", task: "delivery", status: "assigned", replaced_by: null }
        ],
        dependencies: {},
        messages: [],
        results: [{ agent_id: "ex-a", status: "completed" }],
        combined_result: null,
        accepted_by_human: null
      },
      owner,
      0
    );
    const graph = dag.create(project, owner, owner, {
      client_request_id: randomUUID(),
      title: "Сравнение",
      nodes: [
        { id: "a", title: "A", goal: "Create a.md", depends_on: [], requires_critic: false },
        { id: "b", title: "B", goal: "Create b.md", depends_on: ["a"], requires_critic: true }
      ]
    });

    // Simulate observed state after a completed first node and rejected second.
    const stored = dag.get(graph.id, owner)!;
    stored.nodes[0]!.status = "completed";
    stored.nodes[0]!.attempts.push({ work_id: randomUUID() } as never);
    stored.nodes[1]!.status = "failed";
    stored.nodes[1]!.blocked_reason = "CRITIC_REJECTED";
    stored.nodes[1]!.attempts.push({ work_id: randomUUID() } as never);
    dag.save(stored, "critic rejected step b");

    const rejected = nextStarsManagerStep(snapshotOf(mission, dag.get(graph.id, owner)));
    expect(rejected.action).toMatchObject({ type: "correct", node: "b" });
    expect(recoveryScope(snapshotOf(mission, dag.get(graph.id, owner)))).toEqual(["b"]);

    // The same step fails after repair: address the executor, not the finished work.
    const retried = dag.get(graph.id, owner)!;
    retried.nodes[1]!.attempts[0]!.repair = { reason: "critic-revision" } as never;
    dag.save(retried, "addressable retry");
    const storedAgents = mission.agents as StarsManagerSnapshot["mission"]["agents"];
    const withFailure = missions.save(
      {
        ...mission,
        version: mission.version + 1,
        agents: storedAgents.map((agent) =>
          agent.id === "ex-a" ? { ...agent, status: "failed" } : agent
        )
      },
      owner,
      mission.version
    );
    const replaced = nextStarsManagerStep(snapshotOf(withFailure, dag.get(graph.id, owner)));
    expect(replaced.action).toMatchObject({ type: "replace", from: "ex-a", to: "ex-b" });
    expect(recoveryScope(snapshotOf(withFailure, dag.get(graph.id, owner)))).toEqual(["b"]);
  });
});
