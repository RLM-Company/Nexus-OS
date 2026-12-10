import { describe, expect, it } from "vitest";
import { instantiateDocumentTemplate } from "@cosmora/core";
import type { DocumentsV2 } from "@cosmora/contracts";
import {
  activeGeneration,
  currentGenerationJobs,
  selectedGenerationJobs,
  type JobSummary
} from "./documents-v2-generation-client";

const document: DocumentsV2 = {
  ...instantiateDocumentTemplate({
    template_id: "academic-essay",
    template_revision: 1,
    title: "Test"
  }),
  id: "doc",
  revision: 3
};
const target = document.blocks.find((block) => block.kind === "paragraph")!.id;
const job: JobSummary = {
  id: "job",
  document_id: document.id,
  revision: 3,
  kind: "section",
  block_id: target,
  status: "succeeded",
  error_code: null,
  created_at: "now",
  updated_at: "now"
};

describe("Documents V2 generation UI selection", () => {
  it("only accepts explicit current successful section selection", () => {
    const jobs: JobSummary[] = [
      job,
      { ...job, id: "old", revision: 2 },
      { ...job, id: "foreign", document_id: "other" },
      { ...job, id: "active", status: "running" }
    ];
    expect(currentGenerationJobs(document, jobs).map((item) => item.id)).toEqual(["job", "active"]);
    expect(selectedGenerationJobs(document, jobs, { [target]: "job" })).toEqual(["job"]);
    for (const id of ["old", "foreign", "active"])
      expect(selectedGenerationJobs(document, jobs, { [target]: id })).toEqual([]);
    expect(selectedGenerationJobs(document, jobs, {})).toEqual([]);
    expect(activeGeneration(jobs[3]!)).toBe(true);
    expect(activeGeneration(job)).toBe(false);
  });
});
