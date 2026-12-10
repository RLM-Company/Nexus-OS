import { describe, expect, it } from "vitest";
import {
  anchorIngestionFragment,
  fragmentIngestionPage,
  ingestDocumentPages,
  type ExtractedPage,
  type IngestionPage
} from "../src/documents-v2-ingestion.js";
import {
  summarizeDocumentsV2Coverage,
  verifyDocumentsV2Anchor
} from "../src/documents-v2.js";

const source = { source_id: "book", source_revision: 1, total_pages: 5000 };

describe("Documents V2 incremental ingestion", () => {
  it("preserves exact source characters, including surrogate pairs at boundaries", () => {
    const text = "a😀\r\nПример договора";
    const page = fragmentIngestionPage(source, { page: 5000, state: "ocr", text }, 2);
    expect(page.fragments.map((f) => f.text).join("")).toBe(text);
    expect(page.fragments.every((f) => !/[\uD800-\uDBFF]$/u.test(f.text))).toBe(true);
    const first = page.fragments[0]!;
    expect(first.page_start_utf16).toBe(0);
    expect(verifyDocumentsV2Anchor(anchorIngestionFragment(first, 0, 1), first)).toBe(true);
    expect(() => anchorIngestionFragment({ ...first, text: "z" }, 0, 1)).toThrow(
      "INVALID_INGESTION_ANCHOR"
    );
  });

  it("streams 5000 pages and does not report indexed pages as reviewed", async () => {
    async function* pages(): AsyncGenerator<ExtractedPage> {
      await Promise.resolve();
      for (let page = 1; page <= 5000; page++)
        yield page === 4999
          ? { page, state: "unreadable" }
          : { page, state: "text", text: page === 5000 ? "Точная цитата" : "text" };
    }
    let count = 0;
    let last: IngestionPage | undefined;
    const coverage = await ingestDocumentPages(source, pages(), {
      put: (page) => {
        count++;
        last = page;
        return Promise.resolve();
      }
    });
    expect(count).toBe(5000);
    expect(last?.fragments[0]?.text).toBe("Точная цитата");
    expect(summarizeDocumentsV2Coverage(coverage)).toMatchObject({
      indexed: 4999,
      unreadable: 1,
      reviewed: 0,
      complete: false
    });
  });

  it("stops on cancellation and rejects duplicate pages without silently clipping", async () => {
    async function* pages(): AsyncGenerator<ExtractedPage> {
      await Promise.resolve();
      yield { page: 1, state: "text", text: "first" };
      yield { page: 1, state: "text", text: "duplicate" };
      yield { page: 2, state: "text", text: "second" };
    }
    const controller = new AbortController();
    const seen: number[] = [];
    await expect(
      ingestDocumentPages(
        source,
        pages(),
        {
          put: (page) => {
            seen.push(page.page);
            controller.abort();
            return Promise.resolve();
          }
        },
        controller.signal
      )
    ).rejects.toThrow();
    expect(seen).toEqual([1]);
    await expect(
      ingestDocumentPages(source, pages(), { put: () => Promise.resolve() })
    ).rejects.toThrow("DUPLICATE_INGESTION_PAGE");
    expect(fragmentIngestionPage(source, { page: 1, state: "text", text: " " }).state).toBe(
      "unreadable"
    );
  });
});
