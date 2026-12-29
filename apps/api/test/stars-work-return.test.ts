import { expect, it } from "vitest";
import { owner, post, starsWorkRuntime } from "./fixtures/stars-work-runtime.js";

for (const mode of ["success", "changed", "rollback"] as const)
  it("returns accepted manager results to a single isolated Work step: " + mode, async () => {
    let phase = 0;
    const real = await starsWorkRuntime(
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
            {
              name: "result.md",
              content:
                phase === 3
                  ? "manager-final-442"
                  : phase === 4
                    ? "work-finished-441"
                    : "intermediate-private-" + phase
            }
          ]
        };
      }
    );
    const { app, projA, coordinator, works, db, calls } = real;
    const mission = await real.createTeam({
      title: "Проверка",
      input: "input.md",
      criteria: "Полнота",
      tasks: ["Собрать итог", "Проверить данные", "Сверить строки"],
      methods: []
    })("test-return");
    const id = mission.state.execution.graph_id;
    const graph = () => coordinator.dag.get(id, owner, projA)!;
    const step = async (graphId: string) => {
      phase++;
      coordinator.dag.advance();
      const g = coordinator.dag.get(graphId, owner)!;
      const n = g.nodes.find((node) => node.status === "running");
      expect(n, g.execution?.reason ?? "missing step").toBeDefined();
      await coordinator.execute(n!.attempts.at(-1)!.work_id, owner);
      coordinator.dag.reconcileAll();
    };
    coordinator.dag.control(id, owner, {
      version: graph().version,
      action: "run_plan",
      acknowledge_cost: true,
      max_model_requests: 9
    });
    for (let i = 0; i < 3; i++) await step(id);
    const endpoint = mission.base + "/execution/continue-work";
    const input = {
      accepted_sha256: "0".repeat(64),
      goal: "Подготовить сводку",
      acknowledge_cost: true
    };
    expect((await post(app, endpoint, input)).statusCode).toBe(409);
    const accepted = await post(app, mission.base + "/execution/accept", {
      expected_version: graph().version
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect((await post(app, endpoint, input)).statusCode).toBe(409);
    input.accepted_sha256 = accepted.json<{
      execution_acceptance: { sha256: string };
    }>().execution_acceptance.sha256;
    expect((await post(app, endpoint, { ...input, acknowledge_cost: false })).statusCode).toBe(400);
    expect((await post(app, endpoint, { ...input, goal: "  " })).statusCode).toBe(400);
    const count = () => works.dag.list(projA, owner).length;
    const initial = count(),
      before = calls.length;
    if (mode === "changed") {
      const artifact = graph().nodes.find((n) => n.depends_on.length)!.artifacts[0]!;
      db.sqlite
        .prepare("UPDATE work_artifact_versions SET content=? WHERE id=?")
        .run("bad", artifact.id);
      expect((await post(app, endpoint, input)).statusCode).toBe(409);
      expect(count()).toBe(initial);
      expect(calls).toHaveLength(before);
      return;
    }
    if (mode === "rollback") {
      db.sqlite.exec(
        "CREATE TRIGGER reject_receipt BEFORE UPDATE ON stars_missions BEGIN SELECT RAISE(ABORT,'test rollback'); END"
      );
      expect((await post(app, endpoint, input)).statusCode).toBe(500);
      expect(count()).toBe(initial);
      expect(calls).toHaveLength(before);
      return;
    }
    const [a, b] = await Promise.all([post(app, endpoint, input), post(app, endpoint, input)]);
    expect(a.statusCode, a.body).toBe(200);
    expect(b.statusCode, b.body).toBe(200);
    const next = a.json<{ work_continuation: { graph_id: string } }>().work_continuation.graph_id;
    expect(b.json<unknown>()).toMatchObject({ work_continuation: { graph_id: next } });
    expect((await post(app, endpoint, { ...input, goal: "Изменено" })).statusCode).toBe(409);
    expect(count()).toBe(initial + 1);
    expect(calls).toHaveLength(before);
    await step(next);
    const messages = JSON.stringify(calls.slice(before));
    expect(messages).toContain("manager-final-442");
    expect(messages).not.toContain("intermediate-private-");
    expect(messages).not.toContain("project-only-condition");
    expect(coordinator.dag.results(next, owner).files[0]?.content).toBe("work-finished-441");
    expect((await post(app, endpoint, input)).statusCode).toBe(200);
    expect(count()).toBe(initial + 1);
  });
