import { describe, expect, it } from "vitest";
import {
  documentRetrievalTerms,
  rankDocumentFragment,
  retainRankedDocumentCandidate
} from "../src/documents-v2-retrieval.js";
describe("bounded document retrieval", () => {
  it("scores terms case-insensitively with original offsets and does not match inside unrelated words", () => {
    const terms = documentRetrievalTerms("Какова цена договора?");
    expect(rankDocumentFragment("Цена ДОГОВОРА составляет 100.", terms)?.score).toBeGreaterThan(
      rankDocumentFragment("Цена товара.", terms)?.score ?? 0
    );
    expect(rankDocumentFragment("part of a document", ["art"])).toBeNull();
    const text = "😀 ".repeat(900) + "ДОГОВОРА";
    const match = rankDocumentFragment(text, terms)!;
    expect(text.slice(match.start, match.end)).toContain("ДОГОВОРА");
    expect(text.slice(match.start, match.end).isWellFormed()).toBe(true);
  });
  it("keeps a deterministic bounded top-k", () => {
    const items: { score: number; order: number }[] = [];
    for (let i = 0; i < 1000; i++)
      retainRankedDocumentCandidate(items, { score: i % 10, order: i }, 12);
    expect(items).toHaveLength(12);
    expect(items[0]).toEqual({ score: 9, order: 9 });
    expect(() => documentRetrievalTerms("что как")).toThrow("DOCUMENT_GENERATION_REVIEW_QUERY");
  });
});
