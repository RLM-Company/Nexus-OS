import { expect, it } from "vitest";
import { parsePromptProposal } from "../src/media/image-studio-assistant-routes.js";
it("validates the bounded model prompt and never interprets actions", () => {
  expect(parsePromptProposal('{"prompt":"A cat in soft light"}')).toBe("A cat in soft light");
  expect(() => parsePromptProposal('{"prompt":"Cat","execute":true}')).toThrow();
  expect(() => parsePromptProposal(JSON.stringify({ prompt: "x".repeat(1801) }))).toThrow();
});
