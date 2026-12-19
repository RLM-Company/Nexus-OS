import { it, expect } from "vitest";
import {
  createEvidenceSelector,
  researchCoverage,
  evidenceAspects
} from "@cosmora/contracts/research-evidence";
it("extracts exact bounded excerpts around matches late in long paragraphs", () => {
  const text =
    "Unrelated background material and introductory discussion. ".repeat(20) +
    "Alpha pricing: the annual subscription costs fifty units; the terms apply to new customers.";
  const selected = createEvidenceSelector("Alpha pricing subscription")(text);
  expect(selected.length).toBeGreaterThan(0);
  expect(selected.some((s) => s.includes("fifty units"))).toBe(true);
  for (const quote of selected) {
    expect(text.includes(quote)).toBe(true);
    expect(quote.length).toBeLessThanOrEqual(460);
  }
});
it("covers multiple owner-specified aspects and never treats unrelated or unread evidence as support", () => {
  const plan = ["Alpha pricing", "Alpha cancellation", "Alpha geography"];
  const passages = createEvidenceSelector(
    "Alpha subscription",
    plan
  )(
    [
      "The Alpha pricing is fifty units per month under the terms.",
      "The Alpha cancellation period is thirty days under the contract.",
      "The Alpha subscription includes standard access to support."
    ].join("\n")
  );
  expect(passages.some((p) => p.includes("cancellation"))).toBe(true);
  const rows = researchCoverage({
    question: "Alpha subscription",
    planned_queries: plan,
    sources: [
      { url: "https://example.org", status: "read", passages },
      { url: "https://example.net", status: "duplicate", passages: ["Alpha geography"] }
    ]
  });
  expect(rows[0]?.state).toBe("lexical_match");
  expect(rows[1]?.state).toBe("lexical_match");
  expect(rows[2]?.state).toBe("partial");
  expect(rows[2]?.references.every((r) => r.sourceId === "S1")).toBe(true);
});
it("does not mark terms from separate excerpts as a full match and preserves numeric distinctions", () => {
  const rows = researchCoverage({
    question: "Alpha 2026",
    sources: [
      { url: "https://example.org", status: "read", passages: ["Alpha report", "2025 and 2026"] }
    ]
  });
  expect(rows[0]?.state).toBe("partial");
  expect(rows[0]?.matched).toBe(1);
  expect(
    researchCoverage({
      question: "2026",
      sources: [{ url: "https://example.org", status: "read", passages: ["20260"] }]
    })[0]?.state
  ).toBe("none");
  expect(evidenceAspects("Alpha; alpha; beta").length).toBe(2);
});
