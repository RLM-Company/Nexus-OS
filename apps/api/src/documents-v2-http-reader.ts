import type { DocumentPageStore, DocumentSourceStore, DocumentLayoutStore } from "@cosmora/db";
import type { ExtractedPage } from "@cosmora/core";
import { persistDocumentExtraction } from "./documents-v2-extraction.js";
import { UnconfirmedReaderCleanup, type IsolatedDocumentReader } from "./documents-v2-worker.js";

export function createDocumentsV2HttpReader(
  sources: DocumentSourceStore,
  pages: DocumentPageStore,
  config: { url: string; token: string; image: string },
  layouts?: DocumentLayoutStore
): IsolatedDocumentReader {
  const origin = new URL(config.url);
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    !/^[A-Za-z0-9_-]{32,256}$/u.test(config.token) ||
    !/^sha256:[a-f0-9]{64}$/u.test(config.image)
  )
    throw Error("READER_CONFIGURATION_INVALID");
  return async (claim, signal) => {
    signal.throwIfAborted();
    const source = sources.get(claim.scope, claim.source_id);
    if (!source.sealed || source.bytes > 20_000_000 || !["pdf", "docx"].includes(source.format))
      throw Error("READER_SOURCE_INVALID");
    const data = Buffer.concat([...sources.original(claim.scope, claim.source_id)]);
    const read = async (operation: "info" | "page" | "docx", page: number) => {
      signal.throwIfAborted();
      let envelope: Record<string, unknown>;
      try {
        // Wait for verified cleanup even on user cancellation.
        const response = await fetch(new URL("/v1/read/" + operation + "/" + page, origin), {
          method: "POST",
          headers: {
            authorization: "Bearer " + config.token,
            "content-type": "application/octet-stream",
            "x-original-sha256": source.sha256
          },
          body: new Uint8Array(data),
          redirect: "error",
          signal: AbortSignal.timeout(155_000)
        });
        if (!response.body) throw Error("NO_RESPONSE");
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const next = await reader.read();
            if (next.done) break;
            size += next.value.byteLength;
            if (size > 12_500_000) {
              await reader.cancel();
              throw Error("RESPONSE_LIMIT");
            }
            chunks.push(next.value);
          }
        } finally {
          reader.releaseLock();
        }
        envelope = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
        ) as Record<string, unknown>;
        if (!envelope || envelope.cleanup_verified !== true) throw Error("UNCONFIRMED");
      } catch {
        throw new UnconfirmedReaderCleanup();
      }
      signal.throwIfAborted();
      if (envelope.ok !== true) throw Error("READER_FAILED");
      const result = envelope.result as Record<string, unknown> | undefined;
      if (
        !result ||
        result.operation !== operation ||
        result.page !== page ||
        result.sha256 !== source.sha256 ||
        result.image !== config.image
      )
        throw Error("READER_BINDING_MISMATCH");
      return result;
    };
    const metadata = source.format === "pdf" ? await read("info", 0) : await read("docx", 0);
    const version = config.image + ":" + source.format;
    if (metadata.layout_sample !== undefined)
      layouts?.put(claim.scope, source.id, version, metadata.layout_sample);
    const total = source.format === "pdf" ? Number(metadata.total_pages) : 1;
    if (!Number.isSafeInteger(total) || total < 1 || total > 2000) throw Error("READER_PAGE_LIMIT");
    await persistDocumentExtraction(
      pages,
      claim.scope,
      {
        source_id: source.id,
        original_sha256: source.sha256,
        total_pages: total,
        reader_version: config.image + ":" + source.format
      },
      async (page): Promise<ExtractedPage> => {
        const result = source.format === "pdf" ? await read("page", page) : metadata;
        if (
          typeof result.text !== "string" ||
          Buffer.byteLength(result.text) > 2_000_000 ||
          !["text", "ocr", "unreadable"].includes(String(result.method))
        )
          throw Error("READER_RESULT_INVALID");
        if (result.method === "unreadable" || !result.text.trim())
          return { page, state: "unreadable" };
        return { page, state: result.method === "ocr" ? "ocr" : "text", text: result.text };
      },
      signal
    );
  };
}
