import { describe, expect, it } from "vitest";
import {
  applyStarsMissionEvent,
  canReadContext,
  createStarsMission,
  StarsMissionConflict
} from "../src/stars-mission.js";

const brief = (goal: string) =>
  applyStarsMissionEvent(createStarsMission({ id: "m-1", team_scope: "team-stars" }), {
    type: "brief",
    goal
  });

const plan = (state: ReturnType<typeof brief>) =>
  applyStarsMissionEvent(state, {
    type: "plan",
    agents: [
      {
        id: "manager",
        role: "manager",
        task: "координировать",
        context_scopes: ["manager-private"]
      },
      { id: "a1", role: "executor", task: "извлечь", context_scopes: ["a1-private"] },
      { id: "a2", role: "executor", task: "сверить", context_scopes: ["a2-private"] }
    ],
    dependencies: { a2: ["a1"] }
  });

describe("Stars team mission", () => {
  it("keeps completed executors untouched when the manager fails and is replaced", () => {
    let state = plan(brief("Сравнить предложения"));
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a1",
      summary: "извлечено"
    });
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a2",
      summary: "сверено"
    });
    const versionBefore = state.version;
    const a1Result = state.results.find((r) => r.agent_id === "a1")!;
    // A late timeout/failure for the finished executor changes nothing.
    expect(
      applyStarsMissionEvent(state, {
        type: "fail",
        agent_id: "a1",
        reason: "TIMEOUT"
      })
    ).toBe(state);
    // The manager crashes; its role is the only failed one.
    state = applyStarsMissionEvent(state, {
      type: "fail",
      agent_id: "manager",
      reason: "MANAGER_TIMEOUT"
    });
    expect(state.agents.find((a) => a.id === "manager")?.status).toBe("failed");
    expect(state.results.find((r) => r.agent_id === "a1")).toEqual(a1Result);
    state = applyStarsMissionEvent(state, {
      type: "replace",
      failed_agent_id: "manager",
      replacement_id: "manager-2"
    });
    expect(state.agents.find((a) => a.id === "manager-2")?.role).toBe("manager");
    expect(state.agents.find((a) => a.id === "manager-2")?.status).toBe("assigned");
    expect(state.results.find((r) => r.agent_id === "a1")).toEqual(a1Result);
    expect(state.results.find((r) => r.agent_id === "a2")?.summary).toBe("сверено");
    expect(state.version).toBeGreaterThan(versionBefore);
  });

  it("gates a dependent result until the prerequisite executor has finished", () => {
    let state = plan(brief("Сравнить предложения"));
    // The dependent executor reports early: the gate refuses and version is stable.
    const early = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a2",
      summary: "ранний результат"
    });
    expect(early).toBe(state);
    expect(early.results).toHaveLength(0);
    // The prerequisite finishes; now the dependent result is accepted.
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a1",
      summary: "извлечено"
    });
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a2",
      summary: "сверено"
    });
    expect(state.results.map((r) => r.agent_id)).toEqual(["a1", "a2"]);
    expect(state.agents.find((a) => a.id === "a2")?.status).toBe("completed");
  });

  it("rejects cyclic, unknown and duplicate mission dependencies", () => {
    const initial = brief("Отчёт");
    const agents = plan(initial).agents.map(({ id, role, task, context_scopes }) => ({
      id,
      role,
      task,
      context_scopes
    }));
    const invalidDependencies: Array<Record<string, string[]>> = [
      { a1: ["a2"], a2: ["a1"] },
      { a1: ["unknown"] },
      { a1: ["a1"] },
      { a2: ["a1", "a1"] }
    ];
    for (const dependencies of invalidDependencies) {
      expect(applyStarsMissionEvent(initial, { type: "plan", agents, dependencies })).toBe(initial);
    }
    expect(applyStarsMissionEvent(initial, { type: "plan", agents: [...agents, agents[1]!] })).toBe(
      initial
    );
  });

  it("assigns a manager and two executors with dependencies", () => {
    const state = plan(brief("Сравнить предложения"));
    expect(state.stage).toBe("working");
    expect(state.agents.map((a) => a.role)).toEqual(["manager", "executor", "executor"]);
    expect(state.dependencies.a2).toEqual(["a1"]);
  });

  it("keeps personal contexts private but shares the team scope", () => {
    const state = plan(brief("Сравнить предложения"));
    expect(canReadContext(state, "a1", "team-stars")).toBe(true);
    expect(canReadContext(state, "a1", "a1-private")).toBe(true);
    expect(canReadContext(state, "a1", "a2-private")).toBe(false);
    expect(
      applyStarsMissionEvent(state, {
        type: "message",
        from: "outsider",
        to: "a2",
        text: "нельзя",
        expected_version: state.version
      })
    ).toBe(state);
  });

  it("preserves unfinished work on failure and hands it to a replacement", () => {
    let state = plan(brief("Сравнить предложения"));
    state = applyStarsMissionEvent(state, {
      type: "fail",
      agent_id: "a1",
      reason: "PROVIDER_ERROR"
    });
    expect(state.agents.find((a) => a.id === "a1")?.handoff).toBe("извлечь");
    state = applyStarsMissionEvent(state, {
      type: "replace",
      failed_agent_id: "a1",
      replacement_id: "a1b"
    });
    const replacement = state.agents.find((a) => a.id === "a1b");
    expect(replacement?.task).toBe("извлечь");
    expect(replacement?.handoff).toBe("извлечь");
    expect(state.dependencies.a2).toEqual(["a1b"]);
    expect(canReadContext(state, "a1", "a1-private")).toBe(false);
    expect(canReadContext(state, "a1b", "a1-private")).toBe(true);
  });

  it("requires verification before the senior combines the result", () => {
    let state = plan(brief("Сравнить предложения"));
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a1",
      summary: "извлечено",
      artifact_ref: "artifact-1"
    });
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a2",
      summary: "сверено",
      artifact_ref: "artifact-2"
    });
    expect(
      applyStarsMissionEvent(state, {
        type: "combine",
        summary: "итог",
        expected_version: state.version
      })
    ).toBe(state);
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a1",
      verdict: "verified",
      verified_by: "manager"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a2",
      verdict: "verified",
      verified_by: "manager"
    });
    state = applyStarsMissionEvent(state, { type: "combine", summary: "итог" });
    expect(state.stage).toBe("completed");
    expect(state.combined_result).toBe("итог");
  });

  it("keeps accepted results through pause, resume and cancel", () => {
    let state = plan(brief("Сравнить предложения"));
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a1",
      summary: "извлечено"
    });
    const accepted = state.results[0]!;
    state = applyStarsMissionEvent(state, { type: "pause" });
    expect(state.stage).toBe("paused");
    state = applyStarsMissionEvent(state, { type: "resume" });
    expect(state.stage).toBe("working");
    state = applyStarsMissionEvent(state, { type: "cancel" });
    expect(state.stage).toBe("cancelled");
    expect(state.results[0]).toEqual(accepted);
    expect(state.agents.find((agent) => agent.id === "a1")?.status).toBe("completed");
    expect(state.agents.find((agent) => agent.id === "a2")?.status).toBe("cancelled");
    expect(applyStarsMissionEvent(state, { type: "resume" })).toBe(state);
  });

  it("rejects a stale control event", () => {
    const state = plan(brief("Сравнить предложения"));
    expect(() =>
      applyStarsMissionEvent(state, { type: "pause", expected_version: state.version + 1 })
    ).toThrow(StarsMissionConflict);
  });

  it("records the accepted brief with author, responsible and input versions", () => {
    const state = applyStarsMissionEvent(createStarsMission({ id: "m-2", team_scope: "team" }), {
      type: "brief",
      goal: "Сравнить поставщиков",
      author: "owner",
      responsible: "manager",
      input_versions: ["materials@3", "policy@2"],
      criteria: ["доставка отдельной строкой"],
      acceptance_rules: ["проверка старшим"]
    });
    expect(state.brief).toEqual({
      author: "owner",
      responsible: "manager",
      input_versions: ["materials@3", "policy@2"],
      criteria: ["доставка отдельной строкой"],
      acceptance_rules: ["проверка старшим"]
    });
    expect(brief("без метаданных").brief).toBeNull();
  });

  it("records conflicting instructions separately from human acceptance", () => {
    let state = plan(brief("Сравнить предложения"));
    state = applyStarsMissionEvent(state, {
      type: "conflict",
      from: "sub-b",
      text: "Изменить приоритет"
    });
    expect(state.stage).toBe("paused");
    expect(state.stop_reason).toBe("CONFLICTING_INSTRUCTIONS");
    expect(state.question?.toLowerCase()).toContain("нужно решение");
    expect(state.conflicts[0]).toMatchObject({ from: "sub-b" });
    expect(applyStarsMissionEvent(state, { type: "accept", actor: "owner" })).toBe(state);
    state = applyStarsMissionEvent(state, { type: "resume" });
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a1",
      summary: "извлечено"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a1",
      verdict: "verified",
      verified_by: "senior"
    });
    expect(applyStarsMissionEvent(state, { type: "combine", summary: "итог" })).toBe(state);
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a2",
      summary: "сверено"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a2",
      verdict: "verified",
      verified_by: "manager"
    });
    state = applyStarsMissionEvent(state, { type: "combine", summary: "итог" });
    const accepted = applyStarsMissionEvent(state, { type: "accept", actor: "owner" });
    expect(accepted.accepted_by_human).toBe("owner");
    expect(accepted.results[0]!.verified_by).toBe("senior");
    expect(accepted.stop_reason).toBe("CONFLICTING_INSTRUCTIONS");
  });

  it("does not revive a completed mission with a late result or verification", () => {
    let state = plan(brief("Сравнить предложения"));
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a1",
      summary: "извлечено"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a1",
      verdict: "verified",
      verified_by: "manager"
    });
    expect(applyStarsMissionEvent(state, { type: "combine", summary: "итог" })).toBe(state);
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a2",
      summary: "сверено"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a2",
      verdict: "verified",
      verified_by: "manager"
    });
    state = applyStarsMissionEvent(state, { type: "combine", summary: "итог" });
    expect(state.stage).toBe("completed");
    const completed = state;
    expect(
      applyStarsMissionEvent(state, {
        type: "result",
        agent_id: "a1",
        summary: "поздний результат"
      })
    ).toBe(completed);
    expect(
      applyStarsMissionEvent(state, {
        type: "verify",
        agent_id: "a1",
        verdict: "rejected",
        verified_by: "manager"
      })
    ).toBe(completed);
  });

  it("does not overwrite a verified executor result or reassign a finished step", () => {
    let state = plan(brief("Сравнить предложения"));
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a1",
      summary: "проверенные данные",
      artifact_ref: "artifact-original"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a1",
      verdict: "verified",
      verified_by: "manager"
    });
    const checkpoint = structuredClone(state);
    expect(
      applyStarsMissionEvent(checkpoint, {
        type: "result",
        agent_id: "a1",
        summary: "опоздавшие данные",
        artifact_ref: "artifact-late"
      })
    ).toBe(checkpoint);
    expect(
      applyStarsMissionEvent(checkpoint, { type: "assign", agent_id: "a1", task: "повтор" })
    ).toBe(checkpoint);
    expect(
      applyStarsMissionEvent(checkpoint, {
        type: "handoff",
        from: "manager",
        to: "a1",
        task: "повтор"
      })
    ).toBe(checkpoint);
    expect(checkpoint.results).toEqual(state.results);
    const continued = applyStarsMissionEvent(checkpoint, {
      type: "result",
      agent_id: "a2",
      summary: "зависимый результат"
    });
    expect(continued.results).toHaveLength(2);
    expect(continued.results[0]).toEqual(state.results[0]);
  });

  it("keeps a completed mission and its first human acceptance immutable", () => {
    let state = plan(brief("Отчёт"));
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a1",
      summary: "готово"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a1",
      verdict: "verified",
      verified_by: "manager"
    });
    expect(applyStarsMissionEvent(state, { type: "combine", summary: "итог" })).toBe(state);
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "a2",
      summary: "сверено"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "a2",
      verdict: "verified",
      verified_by: "manager"
    });
    state = applyStarsMissionEvent(state, { type: "combine", summary: "итог" });
    expect(state.stage).toBe("completed");
    state = applyStarsMissionEvent(state, { type: "accept", actor: "owner" });
    expect(applyStarsMissionEvent(state, { type: "cancel" })).toBe(state);
    expect(applyStarsMissionEvent(state, { type: "brief", goal: "другая задача" })).toBe(state);
    expect(applyStarsMissionEvent(state, { type: "accept", actor: "owner" })).toBe(state);
    expect(applyStarsMissionEvent(state, { type: "accept", actor: "other" })).toBe(state);
    expect(state.accepted_by_human).toBe("owner");
    expect(state.combined_result).toBe("итог");
  });
});
