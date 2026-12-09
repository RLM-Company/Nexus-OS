import { expect, it } from "vitest";
import { imageLineage } from "./image-studio-lineage";
import type { MediaJob } from "./media-panel";
const job = (id: string, parent?: string): MediaJob => ({
  id,
  kind: "image",
  status: "done",
  created_at: "2026-01-01",
  error_code: null,
  asset: { mime: "image/png", extension: "png", bytes: 1 },
  parameters: parent ? { source_job_id: parent } : null
});
it("keeps actual branches, handles missing parents and cycles", () => {
  expect(
    imageLineage([job("c", "a"), job("a"), job("b", "a")]).map(({ job, depth }) => [job.id, depth])
  ).toEqual([
    ["a", 0],
    ["c", 1],
    ["b", 1]
  ]);
  expect(imageLineage([job("a", "missing")])[0]?.missingParent).toBe(true);
  expect(imageLineage([job("a", "b"), job("b", "a")])).toHaveLength(2);
});
