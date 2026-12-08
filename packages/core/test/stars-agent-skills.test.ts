import { describe, expect, it } from "vitest";
import type { ChatSkillSnapshot, SkillResultEvaluation } from "@cosmora/contracts";
import { bindStarsSkills, checkStarsStyle, skillScopeOrder } from "../src/index.js";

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
