import { parsePresentationDesign, proposePresentationDesign } from "@cosmora/db";
import { expect, it } from "vitest";

it("builds editable local defaults and a proposal from reviewed observations", () => {
  const initial = proposePresentationDesign();
  expect(parsePresentationDesign(initial)).toEqual(initial);
  const fromReference = proposePresentationDesign({
    palette: ["#aabbcc", "#AABBCC", "#112233"],
    typography: "Handwritten headings",
    composition: "Wide margins",
    imagery: "Engravings",
    textures: "Paper",
    style: "Historical editorial",
    uncertainty: "Exact font unknown"
  });
  expect(fromReference.palette).toEqual(["#AABBCC", "#112233"]);
  expect(fromReference.typography).toBe("Handwritten headings");
  expect(fromReference.style).toBe("Historical editorial");
});

it("rejects malformed or oversized design fields", () => {
  const initial = proposePresentationDesign();
  for (const bad of [
    { ...initial, palette: ["red"] },
    { ...initial, palette: ["#FFFFFF", "#ffffff"] },
    { ...initial, density: "invalid" },
    { ...initial, typography: "" },
    { ...initial, instructions: "x".repeat(3001) },
    { ...initial, unexpected: true }
  ])
    expect(() => parsePresentationDesign(bad)).toThrow("INVALID_PRESENTATION_DESIGN");
});
