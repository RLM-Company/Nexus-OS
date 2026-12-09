import { describe, expect, it } from "vitest";
import { estimateReasoningPlan } from "../src/adaptive-reasoning.js";

describe("bounded adaptive reasoning estimate", () => {
  it("distinguishes simple and complex prompts without guessing certainty", () => {
    expect(estimateReasoningPlan({ content: "Привет!" }).effort).toBe("low");
    expect(estimateReasoningPlan({ content: "Hello" }).effort).toBe("low");
    expect(estimateReasoningPlan({ content: "Сколько будет 12 + 15?" }).effort).toBe("low");
    expect(estimateReasoningPlan({ content: "Расскажи о фотосинтезе" }).effort).toBe("medium");
    expect(estimateReasoningPlan({ content: "Докажи теорему и проверь выводы" })).toMatchObject({
      effort: "high",
      selfCheck: true
    });
    expect(
      estimateReasoningPlan({
        content: "1. Найди данные\n2. Составь таблицу\n3. Проверь результат"
      }).effort
    ).toBe("high");
  });
  it("does not mistake attachments, long requests or a greeting prefix for a trivial turn", () => {
    expect(estimateReasoningPlan({ content: "Привет", attachments: [{}] }).effort).not.toBe("low");
    expect(estimateReasoningPlan({ content: "Привет, проанализируй смету" }).effort).toBe("high");
    expect(estimateReasoningPlan({ content: "x".repeat(30000) }).effort).toBe("high");
  });
});
