import { describe, expect, it } from "vitest";
import { createStarsMission, applyStarsMissionEvent, type StarsMission } from "@cosmora/core";
import { evaluateStarsTrigger, starsTriggerOccurrenceKey } from "../src/stars-trigger-evaluator.js";

const at = "2026-12-08T10:00:00.000Z";
const working = (id: string, scope = "project-a"): StarsMission => {
  let mission = createStarsMission({ id, team_scope: scope });
  mission = applyStarsMissionEvent(mission, {
    type: "brief",
    goal: "Do useful work",
    author: "owner",
    responsible: "owner"
  });
  mission = applyStarsMissionEvent(mission, {
    type: "plan",
    agents: [
      {
        id: "executor-1",
        role: "executor",
        task: "Implement",
        context_scopes: [scope]
      }
    ],
    dependencies: {}
  });
  mission = applyStarsMissionEvent(mission, {
    type: "assign",
    agent_id: "executor-1",
    task: "Implement"
  });
  // Event/condition wake is defined only for an actively working mission.
  return {
    ...mission,
    stage: "working" as const,
    agents: mission.agents.map((agent) => ({ ...agent, status: "assigned" as const }))
  };
};

describe("Stars trigger evaluation leaf", () => {
  it("does not wake on an event for a paused or completed mission", () => {
    let mission = working("m-1");
    mission = applyStarsMissionEvent(mission, { type: "pause" });
    const paused = evaluateStarsTrigger(
      { source_id: "evt-1", kind: "event", project_id: null, at },
      [mission]
    );
    expect(paused.wake).toBe(false);
    expect(paused.waiting).toBe(false);
    expect(paused.reason).toBe("terminal_or_paused");
  });

  it("wakes a working mission on an event with no model calls in the evaluator", () => {
    const mission = working("m-2");
    const result = evaluateStarsTrigger(
      { source_id: "evt-2", kind: "event", project_id: null, at },
      [mission]
    );
    expect(result.wake).toBe(true);
    expect(result.mission_id).toBe("m-2");
    expect(result.reason).toBe("event");
  });

  it("ignores an event outside the mission project scope", () => {
    const mission = working("m-3", "project-a");
    const result = evaluateStarsTrigger(
      { source_id: "evt-3", kind: "event", project_id: "project-b", at },
      [mission]
    );
    expect(result.wake).toBe(false);
    expect(result.reason).toBe("project_not_in_scope");
  });

  it("wakes only when all dependency missions are terminal", () => {
    const mission = working("m-4");
    const pendingDependency = working("dep-1");
    const blocked = evaluateStarsTrigger(
      { source_id: "dep-evt", kind: "event", project_id: null, at, wait_for: ["dep-1"] },
      [mission, pendingDependency]
    );
    expect(blocked.wake).toBe(false);
    expect(blocked.waiting).toBe(true);
    expect(blocked.reason).toBe("waiting_for:dep-1");

    let completedDependency = pendingDependency;
    completedDependency = applyStarsMissionEvent(completedDependency, { type: "cancel" });
    const released = evaluateStarsTrigger(
      { source_id: "dep-evt", kind: "event", project_id: null, at, wait_for: ["dep-1"] },
      [mission, completedDependency]
    );
    expect(released.waiting).toBe(false);
    expect(released.wake).toBe(true);
    expect(released.mission_id).toBe("m-4");
  });

  it("treats a missing dependency as pending, never as satisfied", () => {
    const mission = working("m-5");
    const result = evaluateStarsTrigger(
      { source_id: "dep-evt", kind: "event", project_id: null, at, wait_for: ["never-created"] },
      [mission]
    );
    expect(result.wake).toBe(false);
    expect(result.waiting).toBe(true);
    expect(result.reason).toBe("waiting_for:never-created");
  });

  it("uses a stable occurrence key across repeated events and restarts", () => {
    const spec = {
      source_id: "evt-6",
      kind: "condition" as const,
      project_id: null,
      mission_id: "m-6",
      at
    };
    expect(starsTriggerOccurrenceKey(spec)).toBe(starsTriggerOccurrenceKey(spec));
    expect(starsTriggerOccurrenceKey(spec)).not.toBe(
      starsTriggerOccurrenceKey({ ...spec, at: "2026-12-08T10:01:00.000Z" })
    );
  });
});
