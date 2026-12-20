import { describe, expect, it } from "vitest";
import {
  applyStarsMissionEvent,
  createStarsMission,
  createStarsOrg,
  delegateMission,
  type StarsOrgNode
} from "../src/index.js";

const at = "2026-12-19T12:00:00.000Z";
const node = (
  id: string,
  role: StarsOrgNode["role"],
  manager_id: string | null,
  zones: string[],
  instructions?: string
): StarsOrgNode => ({
  id,
  role,
  manager_id,
  responsibility_zones: zones,
  project_ids: ["p1"],
  status: "active",
  effective_from: at,
  ...(instructions ? { agent_config: { instructions } } : {})
});

describe("A02 — saved profile instructions affect delegation", () => {
  const org = () =>
    createStarsOrg("team", [
      node("owner", "owner", null, ["*"]),
      node("chief", "chief", "owner", ["*"]),
      node("sub", "submanager", "chief", ["research"]),
      node(
        "researcher",
        "executor",
        "sub",
        ["research"],
        "Отвечай кратко, указывай дату и источник каждого факта"
      )
    ]);

  it("carries approved instructions into the Work DAG input", () => {
    let mission = createStarsMission({ id: "m1", team_scope: "team" });
    mission = applyStarsMissionEvent(mission, { type: "brief", goal: "Сверить источники" });
    mission = applyStarsMissionEvent(mission, {
      type: "plan",
      agents: [
        { id: "chief", role: "manager", task: "Координировать", context_scopes: ["team"] },
        { id: "researcher", role: "executor", task: "Собрать факты", context_scopes: ["team"] },
        { id: "senior", role: "senior", task: "Проверить", context_scopes: ["team"] }
      ]
    });
    const plan = delegateMission(mission, org(), "p1", { researcher: "research" });
    expect(plan.nodes).toHaveLength(1);
    expect(plan.nodes[0]!.goal).toContain("Инструкции агента: Отвечай кратко");
    expect(plan.nodes[0]!.goal).toContain("источник каждого факта");
  });

  it("keeps the goal within the bounded Work DAG input limit", () => {
    const long = "и ".repeat(1000);
    const longOrg = createStarsOrg("team", [
      node("owner", "owner", null, ["*"]),
      node("chief", "chief", "owner", ["*"]),
      node("sub", "submanager", "chief", ["research"]),
      node("researcher", "executor", "sub", ["research"], long)
    ]);
    // validateStarsAgentConfig allows 8000 chars; the delegation truncates to
    // the remaining goal budget rather than emitting an invalid WorkDag input.
    let mission = createStarsMission({ id: "m2", team_scope: "team" });
    mission = applyStarsMissionEvent(mission, { type: "brief", goal: "Сверить" });
    mission = applyStarsMissionEvent(mission, {
      type: "plan",
      agents: [
        { id: "chief", role: "manager", task: "Координировать", context_scopes: ["team"] },
        { id: "researcher", role: "executor", task: "Собрать", context_scopes: ["team"] },
        { id: "senior", role: "senior", task: "Проверить", context_scopes: ["team"] }
      ]
    });
    const goal = delegateMission(mission, longOrg, "p1", { researcher: "research" }).nodes[0]!.goal;
    expect(goal.length).toBeLessThanOrEqual(4000);
  });

  it("never exceeds the Work DAG limit even with an oversized brief", () => {
    const brief = "Подробное требование. ".repeat(400); // > 4000 chars before the task line
    let mission = createStarsMission({ id: "m3", team_scope: "team" });
    mission = applyStarsMissionEvent(mission, {
      type: "brief",
      goal: "Сверить",
      criteria: [brief]
    });
    mission = applyStarsMissionEvent(mission, {
      type: "plan",
      agents: [
        { id: "chief", role: "manager", task: "Координировать", context_scopes: ["team"] },
        { id: "researcher", role: "executor", task: "Собрать", context_scopes: ["team"] },
        { id: "senior", role: "senior", task: "Проверить", context_scopes: ["team"] }
      ]
    });
    const goal = delegateMission(mission, org(), "p1", { researcher: "research" }).nodes[0]!.goal;
    expect(goal.length).toBeLessThanOrEqual(4000);
    expect(goal).toContain("Задача: Собрать");
  });
});
