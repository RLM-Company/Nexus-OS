import { expect, it } from "vitest";
import { evaluatePairedAI, type EvaluationObservation } from "../src/ai-evaluation.js";

const base: EvaluationObservation = {
  case_id: "one",
  input_sha256: "a".repeat(64),
  mode: "baseline",
  evidence: "recorded",
  criteria: { grounded: true, complete: true },
  latency_ms: 100,
  input_tokens: 80,
  output_tokens: 20,
  cost: { amount: 0.01, currency: "USD" }
};
const candidate: EvaluationObservation = { ...base, mode: "candidate", latency_ms: 80 };

it("compares compatible recorded measurements and preserves currency", () => {
  const result = evaluatePairedAI([base, candidate]);
  expect(result.status).toBe("PASS");
  expect(result.baseline.p95_ms).toBe(100);
  expect(result.candidate.p95_ms).toBe(80);
  expect(result.candidate.recorded_cost_by_currency).toEqual({ USD: 0.01 });
});

it("flags a lost criterion, increased cost and latency", () => {
  const result = evaluatePairedAI([
    base,
    {
      ...candidate,
      criteria: { grounded: false, complete: true },
      cost: { amount: 0.02, currency: "USD" },
      latency_ms: 120
    }
  ]);
  expect(result.status).toBe("FAIL");
  expect(result.quality_regressions).toEqual([{ case_id: "one", criterion: "grounded" }]);
  expect(result.cost_regressions).toEqual(["one"]);
  expect(result.latency_regression).toBe(true);
});

it("does not turn missing costs, mixed currencies or fixtures into acceptance", () => {
  expect(evaluatePairedAI([base, { ...candidate, cost: null }]).status).toBe("INCOMPLETE");
  expect(
    evaluatePairedAI([base, { ...candidate, cost: { amount: 1, currency: "RUB" } }]).status
  ).toBe("INCOMPLETE");
  const fixture = evaluatePairedAI([
    { ...base, evidence: "fixture" },
    { ...candidate, evidence: "fixture" }
  ]);
  expect(fixture.status).toBe("INCOMPLETE");
  expect(fixture.evidence).toBe("contains_fixtures");
});

it("rejects mismatched inputs and duplicate observations", () => {
  expect(() => evaluatePairedAI([base, { ...candidate, input_sha256: "b".repeat(64) }])).toThrow(
    "Unpaired"
  );
  expect(() => evaluatePairedAI([base, base, candidate])).toThrow("Duplicate");
  expect(() => evaluatePairedAI([base, { ...candidate, input_tokens: -1 }])).toThrow("Invalid");
});
