import { expect, it } from "vitest";
import { estimateReasoningPlan, REASONING_SELF_CHECK } from "../src/adaptive-reasoning.js";

it("requests a review for verification tasks without claiming an independent reviewer", () => {
  expect(estimateReasoningPlan({ content: "Проверь расчёт и противоречия" }).selfCheck).toBe(true);
  expect(REASONING_SELF_CHECK).toContain("dependent calculations");
  expect(REASONING_SELF_CHECK).toContain("acknowledge the correction");
  expect(REASONING_SELF_CHECK).toContain("unresolved disagreements");
  expect(REASONING_SELF_CHECK).toContain("not completed work");
  expect(REASONING_SELF_CHECK).toContain("do not claim independent verification");
});
