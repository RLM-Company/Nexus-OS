import { expect, it } from "vitest";
import { parseImageReview } from "../src/media/image-studio-critic-routes.js";
it("validates the review shape and does not invent a second candidate or identity check", () => {
  const report = {
    verdict: "pass",
    observations: ["Clear"],
    recommendation: "",
    preferred: "none",
    identity_consistency: "not_checked"
  };
  expect(parseImageReview(JSON.stringify(report), 1, false)).toEqual(report);
  expect(() => parseImageReview(JSON.stringify({ ...report, preferred: "B" }), 1, false)).toThrow();
  expect(() =>
    parseImageReview(JSON.stringify({ ...report, identity_consistency: "match" }), 1, false)
  ).toThrow();
  expect(
    parseImageReview(JSON.stringify({ ...report, identity_consistency: "uncertain" }), 1, true)
      .identity_consistency
  ).toBe("uncertain");
});
