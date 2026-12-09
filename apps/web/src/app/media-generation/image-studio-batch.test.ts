import { expect, it } from "vitest";
import { batchRequestId, buildImageBatch } from "./image-studio-batch";
it("creates bounded independent prompts for all three batch modes", () => {
  expect(buildImageBatch("variations", "Cat", "", 4)).toEqual(["Cat", "Cat", "Cat", "Cat"]);
  expect(buildImageBatch("batch", "", "One\nTwo", 1)).toEqual(["One", "Two"]);
  expect(buildImageBatch("series", "Character", "Forest\nCity", 1)).toEqual([
    "Character\nСцена: Forest",
    "Character\nСцена: City"
  ]);
  expect(() => buildImageBatch("batch", "", "x\n".repeat(9), 1)).toThrow();
  expect(() => buildImageBatch("series", "", "Forest", 1)).toThrow();
  expect(batchRequestId("11111111-1111-4111-8111-111111111111", 0)).not.toBe(
    batchRequestId("11111111-1111-4111-8111-111111111111", 1)
  );
});
