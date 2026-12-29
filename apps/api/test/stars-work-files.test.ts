import { expect, it } from "vitest";
import { AutomationStore, StarsMissionStore } from "@cosmora/db";
import type { StarsWorkFiles } from "@cosmora/contracts";
import { AutomationRunner } from "../src/automation-runner.js";
import { owner, post, starsWorkRuntime } from "./fixtures/stars-work-runtime.js";

const token = "proof-62951-Строка";
for (const mode of ["denied", "approved", "changed", "archived"])
  it("delivers only verified file contents to the selected Stars team: " + mode, async () => {
    const grant = mode !== "denied";
    const f = await starsWorkRuntime(
      {
        baseUrl: "https://shop.example.com/v1",
        connectorId: "orders",
        document: JSON.stringify({ openapi: "3.0.3", paths: { "/orders": { get: {} } } })
      },
      (req) => {
        if (req.task_type === "manager_work_plan")
          return {
            summary: "Create report",
            instructions: "Prepare result",
            complexity: "simple",
            needs_critic: false,
            requires_external_actions: false
          };
        if (req.task_type === "manager_work_review") return { verdict: "PASS", reason: "Checked" };
        return {
          files: [
            { name: "report.md", content: token },
            { name: "private.md", content: "not-requested-904" }
          ]
        };
      }
    );
    const { works, projects, projA, coordinator, app, db } = f;
    const store = new AutomationStore(db.sqlite),
      stars = new StarsMissionStore(db.sqlite);
    const runner = new AutomationRunner({
      store,
      workflows: works,
      coordinator,
      projects,
      stars
    });
    const definition = works.workflows.create(
      projA,
      owner,
      {
        name: "Проверка отчёта",
        description: "Сформировать отчёт",
        parameters: [],
        nodes: [{ id: "report", title: "Отчёт", goal: "Создать report.md", depends_on: [] }],
        requirements: ["work.files.create"],
        expected_results: ["report.md"],
        conditions: [{ id: "source", kind: "result_check", description: "Проверить итог" }]
      },
      "file-handoff"
    );
    const trigger = store.createTrigger(owner, projA, owner, {
      client_request_id: "test-handoff",
      workflow_id: definition.id,
      definition_version: 1,
      kind: "manual",
      inputs: {}
    });
    const run = store.enqueue(
      owner,
      projA,
      store.setStarsHandoff(owner, trigger.id, 1, true),
      owner
    );
    const graphId = runner.start(owner, run.id, owner).dagId!;
    const step = async (id: string) => {
      coordinator.dag.advance();
      const graph = coordinator.dag.get(id, owner)!;
      const node = graph.nodes.find((n) => n.status === "running")!;
      expect(
        node,
        JSON.stringify(graph.nodes.map((n) => [n.status, n.blocked_reason]))
      ).toBeDefined();
      await coordinator.execute(node.attempts.at(-1)!.work_id, owner);
      coordinator.dag.reconcileAll();
    };
    await step(graphId);
    const completed = runner.reconcile(owner, run.id);
    expect(completed.status).toBe("succeeded");
    const mission = stars.get(completed.stars_mission_id!, owner)!;
    const ref = (mission.automation_source as { files: StarsWorkFiles }).files;
    expect(ref.files.map((x) => x.name)).toEqual(["report.md"]);
    expect(JSON.stringify(mission)).not.toContain(token);
    expect(() => coordinator.dag.starsWorkEvidence("other", projA, ref)).toThrow(
      "STARS_WORK_SOURCE_UNAVAILABLE"
    );
    expect(() => coordinator.dag.starsWorkEvidence(owner, "other", ref)).toThrow(
      "STARS_WORK_SOURCE_UNAVAILABLE"
    );
    expect(() =>
      coordinator.dag.starsWorkEvidence(owner, projA, { ...ref, sha256: "0".repeat(64) })
    ).toThrow("STARS_WORK_FILES_CHANGED");
    const base = "/api/v1/stars/missions/" + mission.id;
    const tasks: [string, string, string] = ["Собрать итог", "Проверить данные", "Сверить строки"];
    const { confirmed, managerId } = f.prepareTeam({
      title: "Проверка",
      input: "report.md",
      criteria: "Полнота",
      tasks,
      methods: []
    });
    const brief = await post(app, base + "/events", {
      type: "brief",
      goal: mission.goal,
      expected_version: mission.version
    });
    expect(brief.statusCode, brief.body).toBe(200);
    const plan = await post(app, base + "/events", {
      type: "plan",
      expected_version: 2,
      agents: tasks.map((task, i) => ({
        id: ["manager", "worker-a", "worker-b"][i],
        role: i ? "executor" : "manager",
        task,
        context_scopes: [projA]
      })),
      dependencies: { manager: ["worker-a", "worker-b"] }
    });
    expect(plan.statusCode, plan.body).toBe(200);
    const bind = {
      expected_version: 3,
      composition_id: confirmed.composition_id,
      manager_instance_id: managerId
    };
    expect(
      (await post(app, base + "/execution", { ...bind, work_files_sha256: "0".repeat(64) }))
        .statusCode
    ).toBe(409);
    const consent = { work_files_sha256: ref.sha256 };
    const payload = grant ? { ...bind, ...consent } : bind;
    const bound = await post(app, base + "/execution", payload);
    expect(bound.statusCode, bound.body).toBe(200);
    expect((await post(app, base + "/execution", payload)).statusCode).toBe(200);
    expect(
      (await post(app, base + "/execution", grant ? bind : { ...bind, ...consent })).statusCode
    ).toBe(409);
    const id = bound.json<{ execution: { graph_id: string } }>().execution.graph_id;
    const graph = coordinator.dag.get(id, owner)!;
    expect(graph.nodes.every((n) => n.attempts.length === 0)).toBe(true);
    const before = f.calls.length;
    coordinator.dag.control(id, owner, {
      version: graph.version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: 9
    });
    if (mode === "changed" || mode === "archived") {
      if (mode === "changed") {
        const changed = db.sqlite
          .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
          .run("substitute", ref.files[0]!.id);
        expect(changed.changes).toBe(1);
      } else {
        const source = coordinator.dag.get(graphId, owner)!;
        works.dag.save({ ...source, archived_at: new Date().toISOString() }, "Archive source");
      }
      coordinator.dag.advance();
      const blocked = coordinator.dag.get(id, owner)!;
      expect(blocked.execution).toMatchObject({
        status: "stopped",
        reason: mode === "changed" ? "DEPENDENCY_ARTIFACT_MISSING" : "STARS_WORK_SOURCE_UNAVAILABLE"
      });
      expect(blocked.nodes.every((n) => n.attempts.length === 0)).toBe(true);
      expect(f.calls).toHaveLength(before);
      return;
    }
    await step(id);
    const requests = f.calls.slice(before);
    expect(requests.length).toBeGreaterThan(0);
    const contents = JSON.stringify(requests);
    expect(contents.includes(token)).toBe(grant);
    expect(contents).not.toContain("not-requested-904");
    expect(contents).not.toContain("private-user-detail");
    expect(contents).not.toContain("project-only-condition");
  });
