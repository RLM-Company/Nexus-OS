import { describe, expect, it } from "vitest";
import type { DocumentsV2 } from "@cosmora/contracts";
import { instantiateDocumentTemplate } from "../src/documents-v2-templates.js";
import {
  buildDocumentReviewPrompt,
  parseDocumentReview,
  reviewDocumentBlocks,
  type ReviewContext
} from "../src/documents-v2-review.js";
const doc: DocumentsV2 = {
  ...instantiateDocumentTemplate({ template_id: "blank", template_revision: 1, title: "Review" }),
  id: "doc",
  revision: 1
};
const evidence = (key: string, source_id: string, quote: string) => ({
  key,
  extraction: "text" as const,
  anchor: {
    source_id,
    source_revision: 1,
    page: 1,
    fragment_id: "p1:0:20",
    fragment_sha256: "a".repeat(64),
    start_utf16: 0,
    end_utf16: quote.length,
    quote
  }
});
const context: ReviewContext = {
  mode: "compare",
  brief: "Сравни",
  coverage: [],
  evidence: [evidence("e1", "s1", "Цена 100 рублей"), evidence("e2", "s2", "Цена 200 рублей")],
  block_offset: 0,
  block_count: 0,
  total_blocks: 1,
  blocks: []
};
const finding = {
  category: "contradiction",
  severity: "high",
  block_id: null,
  message: "Цены различаются",
  suggestion: "Уточнить даты",
  evidence: [
    { key: "e1", quote: "100" },
    { key: "e2", quote: "200" }
  ]
};
const raw = { summary: "Различие", limitations: ["Ограниченная выборка"], findings: [finding] };
describe("document review evidence boundary", () => {
  it("binds exact quoted substrings and rejects fabricated references", () => {
    expect(buildDocumentReviewPrompt(doc, context).input).toContain("Цена 100 рублей");
    expect(parseDocumentReview(doc, context, raw).findings[0]?.evidence[0]?.anchor).toMatchObject({
      source_id: "s1",
      quote: "100",
      start_utf16: 5,
      end_utf16: 8
    });
    expect(() =>
      parseDocumentReview(doc, context, {
        ...raw,
        findings: [
          {
            ...finding,
            evidence: [
              { key: "e1", quote: "999" },
              { key: "e2", quote: "200" }
            ]
          }
        ]
      })
    ).toThrow("INVALID_GENERATION_RESULT");
    expect(() =>
      parseDocumentReview(doc, context, {
        ...raw,
        findings: [{ ...finding, evidence: [{ key: "e1", quote: "100" }] }]
      })
    ).toThrow("INVALID_GENERATION_RESULT");
    expect(() =>
      parseDocumentReview(doc, context, {
        ...raw,
        findings: [{ ...finding, block_id: "invented" }]
      })
    ).toThrow("INVALID_GENERATION_RESULT");
  });
  it("rejects oversized context without silent truncation", () => {
    expect(() =>
      buildDocumentReviewPrompt(doc, {
        ...context,
        evidence: [evidence("e1", "s1", "x".repeat(37000))]
      })
    ).toThrow("DOCUMENT_GENERATION_CONTEXT_LIMIT");
    expect(() => reviewDocumentBlocks(doc, 1, 1)).toThrow("DOCUMENT_GENERATION_REVIEW_RANGE");
  });
});
