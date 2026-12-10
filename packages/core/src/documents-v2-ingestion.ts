import { createHash } from "node:crypto";
import type { DocumentsV2Anchor, DocumentsV2Coverage } from "@cosmora/contracts";
import type { DocumentsV2SourceFragment } from "./documents-v2.js";

export type IngestionSource = {
  source_id: string;
  source_revision: number;
  total_pages: number;
};
export type ExtractedPage =
  | { page: number; state: "text" | "ocr"; text: string }
  | { page: number; state: "blank" | "unreadable" | "failed" };
export type IngestionFragment = DocumentsV2SourceFragment & {
  page: number;
  page_start_utf16: number;
  page_end_utf16: number;
  extraction: "text" | "ocr";
};
export type IngestionPage = {
  source: IngestionSource;
  page: number;
  state: ExtractedPage["state"];
  fragments: IngestionFragment[];
  text_sha256: string | null;
  text_bytes: number;
};
export type IngestionSink = {
  // Implementations must atomically persist a page or reject without partial writes.
  // Existing immutable source pages must be idempotent on identical input.
  put(page: IngestionPage): Promise<void>;
};
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const idPattern = /^[A-Za-z0-9._:-]{1,128}$/u;
export const INGESTION_LIMITS = {
  pages: 10_000,
  bytesPerPage: 2_000_000,
  bytesPerPass: 250_000_000,
  fragmentChars: 4_000
} as const;

function validateSource(source: IngestionSource): void {
  if (
    !idPattern.test(source.source_id) ||
    !Number.isSafeInteger(source.source_revision) ||
    source.source_revision < 1 ||
    !Number.isSafeInteger(source.total_pages) ||
    source.total_pages < 1 ||
    source.total_pages > INGESTION_LIMITS.pages
  )
    throw new Error("INVALID_INGESTION_SOURCE");
}

/** Extracted text stays byte-for-byte unchanged, including whitespace and CRLF. */
export function fragmentIngestionPage(
  source: IngestionSource,
  input: ExtractedPage,
  fragmentChars: number = INGESTION_LIMITS.fragmentChars
): IngestionPage {
  validateSource(source);
  if (!Number.isSafeInteger(input.page) || input.page < 1 || input.page > source.total_pages)
    throw new Error("INVALID_INGESTION_PAGE");
  if (!Number.isSafeInteger(fragmentChars) || fragmentChars < 2 || fragmentChars > 10_000)
    throw new Error("INVALID_FRAGMENT_SIZE");
  const result: IngestionPage = {
    source: { ...source },
    page: input.page,
    state: input.state,
    fragments: [],
    text_sha256: null,
    text_bytes: 0
  };
  if (!("text" in input)) return result;
  result.text_bytes = Buffer.byteLength(input.text, "utf8");
  if (result.text_bytes > INGESTION_LIMITS.bytesPerPage) throw new Error("PAGE_LIMIT");
  // An empty extraction is not evidence that the original physical page is blank.
  if (!input.text.trim()) {
    result.state = "unreadable";
    return result;
  }
  result.text_sha256 = digest(input.text);
  for (let start = 0; start < input.text.length; ) {
    let end = Math.min(input.text.length, start + fragmentChars);
    const previous = input.text.charCodeAt(end - 1);
    const next = input.text.charCodeAt(end);
    if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
    const text = input.text.slice(start, end);
    result.fragments.push({
      source_id: source.source_id,
      source_revision: source.source_revision,
      page: input.page,
      fragment_id: `p${input.page}:${start}:${end}`,
      fragment_sha256: digest(text),
      text,
      page_start_utf16: start,
      page_end_utf16: end,
      extraction: input.state
    });
    start = end;
  }
  return result;
}

/** One bounded page at a time, no model call and no full-document text concatenation. */
export async function ingestDocumentPages(
  source: IngestionSource,
  pages: AsyncIterable<ExtractedPage>,
  sink: IngestionSink,
  signal?: AbortSignal
): Promise<DocumentsV2Coverage> {
  validateSource(source);
  const statuses: DocumentsV2Coverage["pages"] = [];
  const seen = new Set<number>();
  let bytes = 0;
  signal?.throwIfAborted();
  for await (const input of pages) {
    signal?.throwIfAborted();
    if (seen.has(input.page)) throw new Error("DUPLICATE_INGESTION_PAGE");
    const page = fragmentIngestionPage(source, input);
    bytes += page.text_bytes;
    if (bytes > INGESTION_LIMITS.bytesPerPass) throw new Error("INGESTION_LIMIT");
    signal?.throwIfAborted();
    await sink.put(page);
    seen.add(input.page);
    const state =
      page.state === "text" || page.state === "ocr" || page.state === "blank"
        ? "indexed"
        : page.state;
    statuses.push({ page: page.page, state });
  }
  signal?.throwIfAborted();
  return {
    ...source,
    pages: statuses.sort((a, b) => a.page - b.page)
  };
}

export function anchorIngestionFragment(
  fragment: IngestionFragment,
  start: number,
  end: number
): DocumentsV2Anchor {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > fragment.text.length ||
    digest(fragment.text) !== fragment.fragment_sha256
  )
    throw new Error("INVALID_INGESTION_ANCHOR");
  return {
    source_id: fragment.source_id,
    source_revision: fragment.source_revision,
    page: fragment.page,
    fragment_id: fragment.fragment_id,
    fragment_sha256: fragment.fragment_sha256,
    start_utf16: start,
    end_utf16: end,
    quote: fragment.text.slice(start, end)
  };
}
