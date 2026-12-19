import { describe, expect, it } from "vitest";
import { applyStarsMissionEvent, createStarsMission, shouldWakeStars } from "../src/index.js";

const base = (stage: "working" | "paused" | "completed") => {
  let mission = createStarsMission({ id: "m1", team_scope: "team" });
  mission = applyStarsMissionEvent(mission, { type: "brief", goal: "Сверить" });
  mission = applyStarsMissionEvent(mission, {
    type: "plan",
    agents: [
      { id: "chief", role: "manager", task: "координировать", context_scopes: ["team"] },
      { id: "worker", role: "executor", task: "сверить", context_scopes: ["team"] },
      { id: "senior", role: "senior", task: "проверить", context_scopes: ["team"] }
    ]
  });
  return { ...mission, stage };
};

describe("A09 — event-driven wake without busy waiting", () => {
  it("sees an assigned or working agent without a result as pending work", () => {
    const mission = base("working");
    const query = {
      kind: "condition" as const,
      source_id: "poll-1",
      project_id: null,
      at: "2026-12-19T10:00:00Z",
      condition: "pending_result" as const
    };
    expect(shouldWakeStars(mission, query).wake).toBe(true);
    expect(
      shouldWakeStars(
        { ...mission, agents: mission.agents.map((a) => ({ ...a, status: "working" as const })) },
        query
      ).wake
    ).toBe(true);
  });

  it("does not wake again once every agent has a result", () => {
    const mission = base("working");
    const withResults = {
      ...mission,
      results: mission.agents.map((agent) => ({
        agent_id: agent.id,
        summary: "готово",
        artifact_ref: null,
        verification: "pending" as const,
        verified_by: null
      }))
    };
    expect(
      shouldWakeStars(withResults, {
        kind: "condition",
        source_id: "poll-2",
        project_id: null,
        at: "2026-12-19T10:00:00Z",
        condition: "pending_result"
      }).wake
    ).toBe(false);
  });

  it("never wakes a paused or completed mission for events or schedules", () => {
    for (const stage of ["paused", "completed"] as const) {
      const decision = shouldWakeStars(base(stage), {
        kind: "schedule",
        source_id: "timer-1",
        project_id: null,
        at: "2026-12-19T10:00:00Z"
      });
      expect(decision).toMatchObject({ wake: false, reason: "terminal_or_paused" });
    }
  });
});
