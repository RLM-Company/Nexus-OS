import { describe, expect, it } from "vitest";
import { combineDocumentReviews } from "../src/documents-v2-review-collection.js";
import type { DocumentReview } from "../src/documents-v2-review.js";
const report: DocumentReview = {
  document_id: "doc",
  revision: 1,
  mode: "search",
  coverage: [
    {
      source_id: "s1",
      first_page: 1,
      last_page: 2,
      total_pages: 4,
      pages: [
        { page: 1, state: "text", supplied_fragments: 1 },
        { page: 2, state: "pending", supplied_fragments: 0 }
      ]
    }
  ],
  block_offset: 0,
  block_count: 1,
  total_blocks: 3,
  supplied_blocks: ["b1"],
  findings: [],
  summary: "First",
  limitations: []
};
describe("document review collection", () => {
  it("counts unique page and block coverage without claiming all pages were read", () => {
    const second: DocumentReview = {
      ...report,
      coverage: [
        {
          source_id: "s1",
          first_page: 2,
          last_page: 3,
          total_pages: 4,
          pages: [
            { page: 2, state: "text", supplied_fragments: 1 },
            { page: 3, state: "text", supplied_fragments: 0 }
          ]
        }
      ]
    };
    const result = combineDocumentReviews("doc", 1, [
      { job_id: "j1", report },
      { job_id: "j2", report: second }
    ]);
    expect(result.sources).toEqual([
      {
        source_id: "s1",
        total_pages: 4,
        encountered_pages: 3,
        readable_pages: 3,
        supplied_pages: 2,
        unvisited_pages: 1
      }
    ]);
    expect(result.block_count).toBe(1);
    expect(result.reports).toHaveLength(2);
  });
  it("rejects duplicate and stale reports", () => {
    expect(() =>
      combineDocumentReviews("doc", 1, [
        { job_id: "j1", report },
        { job_id: "j1", report }
      ])
    ).toThrow("DOCUMENT_REVIEW_BATCH_LIMIT");
    expect(() => combineDocumentReviews("doc", 2, [{ job_id: "j1", report }])).toThrow(
      "DOCUMENT_GENERATION_STALE"
    );
  });
});
