import type { ReviewContext } from "@cosmora/core";
import { describe, expect, it } from "vitest";
import { resolveDocumentSemanticContext } from "../src/documents-v2-semantic.js";
const evidence = (key: string, quote: string) => ({
  key,
  extraction: "text" as const,
  anchor: {
    source_id: "s1",
    source_revision: 1,
    page: 1,
    fragment_id: key,
    fragment_sha256: "a".repeat(64),
    start_utf16: 0,
    end_utf16: quote.length,
    quote
  }
});
const candidate = evidence("s1", "Стоимость товара составляет 100 рублей");
const other = evidence("s2", "Нейтральное описание");
const context: ReviewContext = {
  mode: "semantic",
  brief: "Сколько стоит покупка?",
  coverage: [
    {
      source_id: "s1",
      first_page: 1,
      last_page: 1,
      total_pages: 1,
      pages: [{ page: 1, state: "text", supplied_fragments: 0 }]
    }
  ],
  evidence: [],
  blocks: [],
  block_offset: 0,
  block_count: 0,
  total_blocks: 0,
  retrieval: {
    method: "ranked_keywords_fallback",
    scanned_fragments: 2,
    selected_fragments: 0,
    candidates: 2
  },
  semantic_candidates: [other, candidate]
};
describe("document semantic retrieval (mock local encoder)", () => {
  it("uses mock local semantic scores even without shared words", async () => {
    const result = await resolveDocumentSemanticContext(
      context,
      {
        rank: () => Promise.resolve({ encoder: "test-only", scores: [0.1, 0.9] }),
        drain: () => Promise.resolve()
      },
      new AbortController().signal
    );
    expect(result.retrieval?.method).toBe("semantic_local");
    expect(result.evidence[0]).toEqual(candidate);
    expect(result.coverage[0]?.pages[0]?.supplied_fragments).toBe(2);
  });
  it("falls back explicitly, and fails without evidence or on cancellation", async () => {
    const signal = new AbortController().signal;
    expect(
      (
        await resolveDocumentSemanticContext(
          { ...context, evidence: [candidate] },
          undefined,
          signal
        )
      ).retrieval?.method
    ).toBe("ranked_keywords_fallback");
    await expect(resolveDocumentSemanticContext(context, undefined, signal)).rejects.toThrow(
      "GENERATION_SEMANTIC_UNAVAILABLE"
    );
    const controller = new AbortController();
    await expect(
      resolveDocumentSemanticContext(
        context,
        {
          rank: () => {
            controller.abort();
            return Promise.reject(Error("cancelled"));
          },
          drain: () => Promise.resolve()
        },
        controller.signal
      )
    ).rejects.toThrow();
  });
});
