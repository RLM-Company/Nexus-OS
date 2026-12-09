import { parsePresentationPlan, partitionPresentationSource } from "@cosmora/db";
import { expect, it } from "vitest";

it("preserves every source character, including line endings, whitespace and Unicode", () => {
  const source = "  История 🗺️\n".repeat(90);
  const parts = partitionPresentationSource(source, 4);
  expect(parts).toHaveLength(4);
  expect(parts.join("")).toBe(source);
  const ids = ["a", "b", "c", "d"];
  const plan = parts.map((body, i) => ({
    slide_id: ids[i]!,
    title: "Title",
    body,
    notes: "",
    direction: "Layout"
  }));
  expect(parsePresentationPlan(plan, ids, source)).toEqual(plan);
  expect(() => parsePresentationPlan(plan, ids, source.trim())).toThrow();
  expect(() => parsePresentationPlan(plan.toReversed(), ids, source)).toThrow();
  expect(() => partitionPresentationSource("x".repeat(701), 1)).toThrow(
    "SOURCE_REQUIRES_MORE_SLIDES"
  );
});
