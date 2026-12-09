import { expect, it } from "vitest";
import { parseReferenceAnalysis } from "../src/presentation-reference-analysis.js";

const sample = {
  palette: ["#aabbcc", "#112233"],
  typography: "Sans-serif, approximate",
  composition: "Asymmetric grid",
  imagery: "Photography",
  textures: "Paper",
  style: "Editorial",
  uncertainty: "Exact font unknown"
};

it("accepts bounded structured visual observations without claiming exact fonts", () => {
  expect(parseReferenceAnalysis(JSON.stringify(sample))).toEqual({
    ...sample,
    palette: ["#AABBCC", "#112233"]
  });
});

it("rejects malformed, oversized and unexpected model output", () => {
  for (const bad of [
    "not json",
    JSON.stringify({ ...sample, palette: ["red"] }),
    JSON.stringify({ ...sample, typography: "" }),
    JSON.stringify({ ...sample, style: "x".repeat(1201) }),
    JSON.stringify({ ...sample, tool: "execute" })
  ])
    expect(() => parseReferenceAnalysis(bad)).toThrow();
});
