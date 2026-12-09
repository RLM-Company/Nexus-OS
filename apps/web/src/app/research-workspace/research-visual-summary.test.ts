import { expect, it } from "vitest";
import { parseVisualView } from "../visual-response-schema";
import { researchVisualSummary } from "./research-visual-summary";

it("derives coverage from actual saved sources, never from fictional statistics", () => {
  const view = researchVisualSummary({
    attempts: 1,
    next_index: 2,
    candidates: [
      { url: "https://example.org/a" },
      { url: "https://example.org/b" },
      { url: "https://example.org/c" }
    ],
    sources: [
      {
        title: "A",
        url: "https://example.org/a",
        status: "read",
        passages: ["One", "Two"],
        checked_at: "2026-12-08"
      },
      {
        title: "B",
        url: "https://example.org/b",
        status: "unavailable",
        passages: [],
        checked_at: "2026-12-08"
      }
    ],
    activity: { searches: 1, read_attempts: 2, reused: 0, model_dispatches: 0 }
  });
  expect(parseVisualView(JSON.stringify(view))).toEqual(view);
  if (view.type !== "dashboard") throw Error("Unexpected view");
  expect(view.blocks[1]).toMatchObject({
    type: "chart",
    series: [{ label: "Адреса", values: [1, 1, 1] }]
  });
});
