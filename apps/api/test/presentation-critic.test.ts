import { parseVisualCritic, parseRenderReview } from "@cosmora/db";
import { expect, it } from "vitest";
it("requires a coherent visual verdict, and distinguishes manual from model review", () => {
  const pass = { verdict: "PASS", text_fidelity: "match", issues: [], correction: "" };
  expect(parseVisualCritic(JSON.stringify(pass))).toEqual(pass);
  expect(() =>
    parseVisualCritic(JSON.stringify({ ...pass, text_fidelity: "uncertain" }))
  ).toThrow();
  expect(() => parseVisualCritic(JSON.stringify({ ...pass, verdict: "REVISE" }))).toThrow();
  expect(
    parseVisualCritic(
      JSON.stringify({
        verdict: "REVISE",
        text_fidelity: "mismatch",
        issues: ["Wrong title"],
        correction: "Use exact title"
      })
    ).verdict
  ).toBe("REVISE");
  expect(
    parseRenderReview({ kind: "manual", job_id: "job", reason: "Reviewed by user" }).kind
  ).toBe("manual");
  expect(() =>
    parseRenderReview({ kind: "model", job_id: "job", reason: "Reviewed by user" })
  ).toThrow();
});
