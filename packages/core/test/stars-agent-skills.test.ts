import { describe, expect, it } from "vitest";
import type { ChatSkillSnapshot, SkillResultEvaluation } from "@cosmora/contracts";
import {
  bindStarsSkills,
  checkStarsStyle,
  skillScopeOrder,
  createStarsMission,
  applyStarsMissionEvent
} from "../src/index.js";

const skill = (
  id: string,
  scope: NonNullable<ChatSkillSnapshot["scope"]>,
  instructions: string
): ChatSkillSnapshot => ({
  skill_id: id,
  version: 1,
  name: id,
  summary: id,
  instructions,
  scope
});

describe("Stars skills adapter", () => {
  it("uses canonical precedence and reports suppressed rules", () => {
    const bindings = bindStarsSkills([
      skill("style", "owner", "Owner style"),
      skill("style", "task", "Task style overrides owner"),
      skill("extra", "project", "Project rule")
    ]);
    expect(bindings.find((b) => b.skill_id === "style")?.scope).toBe("task");
    expect(bindings.find((b) => b.skill_id === "style")?.suppressed).toEqual(["style@owner"]);
    expect(skillScopeOrder()).toEqual(["task", "chat", "project", "owner"]);
  });

  it("bounds size and never invents a skill", () => {
    const bindings = bindStarsSkills(
      [skill("a", "owner", "x".repeat(500)), skill("b", "owner", "y".repeat(500))],
      { max_rules: 5, max_bytes: 600 }
    );
    expect(bindings.length).toBe(1);
    expect(bindings[0]?.skill_id).toBe("a");
    expect(bindStarsSkills([])).toEqual([]);
  });

  it("records an explicit style check on a mission result without auto-verifying it", () => {
    let state = createStarsMission({ id: "style-mission", team_scope: "team-style" });
    state = applyStarsMissionEvent(state, { type: "brief", goal: "Сравнить цены" });
    state = applyStarsMissionEvent(state, {
      type: "plan",
      agents: [
        { id: "chief", role: "manager", task: "координировать", context_scopes: [] },
        { id: "worker", role: "executor", task: "сверить", context_scopes: [] }
      ]
    });
    const evaluation: SkillResultEvaluation = {
      source: "A: 5 days; B: 7 days",
      answer: "- A: 5 days\n- B: 7 days",
      required_facts: ["5 days", "7 days"],
      forbidden: ["guaranteed"],
      format: "bullets"
    };
    const mismatch = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "worker",
      summary: "guaranteed",
      style_evaluation: evaluation
    });
    expect(mismatch.results[0]?.style_check?.passed).toBe(false);
    expect(mismatch.results[0]?.verification).toBe("pending");
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "worker",
      summary: evaluation.answer,
      style_evaluation: evaluation
    });
    const result = state.results.find((r) => r.agent_id === "worker")!;
    expect(result.style_check?.passed).toBe(true);
    expect(result.style_check?.not_checked).toContain("truth");
    expect(result.verification).toBe("pending");
    expect(result.verified_by).toBeNull();
  });

  it("checks style deterministically without claiming truth", () => {
    const evaluation: SkillResultEvaluation = {
      source: "Supplier A: 5 days; supplier B: 7 days.",
      answer: "- Supplier A: 5 days\n- Supplier B: 7 days",
      required_facts: ["5 days", "7 days"],
      forbidden: ["guaranteed"],
      format: "bullets"
    };
    const report = checkStarsStyle(evaluation);
    expect(report).toMatchObject({
      passed: true,
      not_checked: ["truth", "intelligence", "benchmark_gain"]
    });
  });
});
