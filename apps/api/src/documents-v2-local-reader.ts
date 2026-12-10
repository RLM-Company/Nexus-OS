import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { INGESTION_LIMITS, type ExtractedPage } from "@cosmora/core";
import { DocumentPageStore, DocumentSourceStore, type DocumentSourceScope } from "@cosmora/db";
import { persistDocumentExtraction } from "./documents-v2-extraction.js";

const MAX_PDF_BYTES = 20_000_000;
const MAX_OFFICE_BYTES = 16 * 1024 * 1024;
const MAX_PDF_PAGES = 2_000;
const MAX_NATIVE_OUTPUT = INGESTION_LIMITS.bytesPerPage;
const require = createRequire(import.meta.url);
type BinaryPaths = { pdfinfo: string; pdftotext: string; pdftoppm: string; tesseract: string };
export type LocalReaderConfig = {
  /** These executables must be supplied by the isolated worker operator, never by a request. */
  binaries: BinaryPaths;
  /** Version of the pinned tools, OCR language data and extraction configuration. */
  version: string;
};
type ReaderReceipt = {
  coverage: Awaited<ReturnType<typeof persistDocumentExtraction>>;
  unit: "physical_page" | "logical_text";
  limitations: string[];
};

function run(
  executable: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal
): Promise<Buffer> {
  signal?.throwIfAborted();
  if (!isAbsolute(executable)) throw Error("READER_EXECUTABLE_INVALID");
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        cwd,
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: cwd, TMPDIR: cwd },
        encoding: "buffer",
        maxBuffer: MAX_NATIVE_OUTPUT,
        timeout: 60_000,
        killSignal: "SIGKILL",
        windowsHide: true,
        ...(signal ? { signal } : {})
      },
      (error, stdout) => {
        if (error) reject(Error("READER_EXECUTION_FAILED"));
        else resolve(stdout);
      }
    );
  });
}
function decode(data: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
}
function textPage(page: number, state: "text" | "ocr", text: string): ExtractedPage {
  if (Buffer.byteLength(text) > MAX_NATIVE_OUTPUT) throw Error("READER_TEXT_LIMIT");
  return text.trim() ? { page, state, text } : { page, state: "unreadable" };
}

/** Internal adapter for an isolated, network-disabled reader worker. Do not mount on the public API host. */
export async function extractWithLocalReader(
  sources: DocumentSourceStore,
  pages: DocumentPageStore,
  scope: DocumentSourceScope,
  sourceId: string,
  config: LocalReaderConfig,
  signal?: AbortSignal
): Promise<ReaderReceipt> {
  signal?.throwIfAborted();
  if (!/^[A-Za-z0-9._:-]{1,90}$/u.test(config.version)) throw Error("READER_VERSION_INVALID");
  const source = sources.get(scope, sourceId);
  if (!source.sealed) throw Error("SOURCE_NOT_SEALED");
  const cap =
    source.format === "pdf"
      ? MAX_PDF_BYTES
      : source.format === "docx"
        ? MAX_OFFICE_BYTES
        : MAX_NATIVE_OUTPUT;
  if (source.bytes > cap) throw Error("READER_FILE_LIMIT");
  const scratch = await mkdtemp(join(tmpdir(), "kosmora-doc-v2-"));
  const file = join(scratch, "original." + source.format);
  try {
    const handle = await open(file, "wx", 0o600);
    try {
      for (const chunk of sources.original(scope, sourceId)) {
        signal?.throwIfAborted();
        await handle.writeFile(chunk);
      }
    } finally {
      await handle.close();
    }
    signal?.throwIfAborted();
    if (source.format !== "pdf") {
      const bytes = await readFile(file);
      let text: string;
      const limitations = ["One logical text unit, not a physical page count."];
      if (source.format === "docx") {
        const enginePath = existsSync(
          new URL("./document-workspace/office-text.cjs", import.meta.url)
        )
          ? new URL("./document-workspace/office-text.cjs", import.meta.url)
          : new URL("../../../desktop/windows/workspace/office-text.cjs", import.meta.url);
        const engine = require(fileURLToPath(enginePath)) as {
          extractOfficeText: (
            name: string,
            bytes: Buffer,
            options: { allowEmpty: boolean }
          ) => { text: string };
        };
        text = engine.extractOfficeText("original.docx", bytes, { allowEmpty: true }).text;
        limitations.push(
          "DOCX main-body text only; no physical pagination, headers, notes or image OCR."
        );
      } else {
        text = decode(bytes);
      }
      return {
        coverage: await persistDocumentExtraction(
          pages,
          scope,
          {
            source_id: sourceId,
            original_sha256: source.sha256,
            total_pages: 1,
            reader_version: config.version + ":" + source.format
          },
          () => Promise.resolve(textPage(1, "text", text)),
          signal
        ),
        unit: "logical_text",
        limitations
      };
    }

    const { pdfinfo, pdftotext, pdftoppm, tesseract } = config.binaries;
    const info = decode(await run(pdfinfo, [file], scratch, signal));
    const pageCount = Number(/^Pages:\s+(\d+)\s*$/mu.exec(info)?.[1]);
    if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > MAX_PDF_PAGES)
      throw Error("READER_PAGE_LIMIT");
    if (!/^Encrypted:\s+no\b/mu.test(info)) throw Error("READER_ENCRYPTED_PDF");
    return {
      coverage: await persistDocumentExtraction(
        pages,
        scope,
        {
          source_id: sourceId,
          original_sha256: source.sha256,
          total_pages: pageCount,
          reader_version: config.version + ":pdf"
        },
        async (page, abort) => {
          const index = String(page);
          const native = decode(
            await run(
              pdftotext,
              ["-f", index, "-l", index, "-enc", "UTF-8", "-nopgbrk", file, "-"],
              scratch,
              abort
            )
          );
          if (native.trim()) return textPage(page, "text", native);
          const prefix = join(scratch, "scan");
          const png = prefix + ".png";
          try {
            await run(
              pdftoppm,
              ["-f", index, "-l", index, "-scale-to", "1800", "-singlefile", "-png", file, prefix],
              scratch,
              abort
            );
            const recognized = decode(
              await run(tesseract, [png, "stdout", "-l", "rus+eng", "--psm", "3"], scratch, abort)
            );
            return textPage(page, "ocr", recognized);
          } finally {
            await rm(png, { force: true });
          }
        },
        signal
      ),
      unit: "physical_page",
      limitations: [
        "OCR runs only when native text is absent; mixed pages and image captions may be incomplete.",
        "OCR can misread text; native extraction may change layout and reading order.",
        "Indexed pages are not reviewed pages."
      ]
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
