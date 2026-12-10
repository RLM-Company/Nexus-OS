import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { readDocxLayout, readPdfLayout } from "./layout.mjs";

const [operation, pageArg, expected] = process.argv.slice(2);
if (!["info", "page", "docx"].includes(operation) || !/^[a-f0-9]{64}$/.test(expected ?? ""))
  throw Error("INVALID_OPERATION");
const page = Number(pageArg);
if (!Number.isInteger(page) || (operation === "page" ? page < 1 || page > 2000 : page !== 0))
  throw Error("INVALID_PAGE");
const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > 20_000_000) throw Error("INPUT_LIMIT");
  chunks.push(chunk);
}
const data = Buffer.concat(chunks);
if (createHash("sha256").update(data).digest("hex") !== expected) throw Error("HASH_MISMATCH");
const dir = mkdtempSync("/tmp/reader-");
const file = join(dir, "source.pdf");
const run = (binary, args) =>
  execFileSync(binary, args, {
    cwd: dir,
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: dir, TMPDIR: dir },
    timeout: 35000,
    maxBuffer: 2000000,
    stdio: ["ignore", "pipe", "pipe"]
  });
const decode = (bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
try {
  let payload;
  if (operation === "docx") {
    const { extractOfficeText } = createRequire(import.meta.url)("./office-text.cjs");
    const text = extractOfficeText("source.docx", data, { allowEmpty: true }).text;
    payload = {
      text,
      method: text.trim() ? "text" : "unreadable",
      layout_sample: readDocxLayout(data)
    };
  } else {
    writeFileSync(file, data, { mode: 0o600, flag: "wx" });
    if (operation === "info") {
      const info = decode(run("/usr/bin/pdfinfo", [file]));
      const total = Number(/^Pages:\s+(\d+)\s*$/m.exec(info)?.[1]);
      if (
        !Number.isSafeInteger(total) ||
        total < 1 ||
        total > 2000 ||
        !/^Encrypted:\s+no\b/m.test(info)
      )
        throw Error("PDF_NOT_SUPPORTED");
      payload = { total_pages: total, layout_sample: readPdfLayout(info) };
    } else {
      const index = String(page);
      let text = decode(
        run("/usr/bin/pdftotext", [
          "-f",
          index,
          "-l",
          index,
          "-enc",
          "UTF-8",
          "-nopgbrk",
          file,
          "-"
        ])
      );
      let method = "text";
      if (!text.trim()) {
        const prefix = join(dir, "scan");
        run("/usr/bin/pdftoppm", [
          "-f",
          index,
          "-l",
          index,
          "-scale-to",
          "1800",
          "-singlefile",
          "-png",
          file,
          prefix
        ]);
        text = decode(
          run("/usr/bin/tesseract", [prefix + ".png", "stdout", "-l", "rus+eng", "--psm", "3"])
        );
        method = "ocr";
      }
      payload = { text, method: text.trim() ? method : "unreadable" };
    }
  }
  if (payload.text !== undefined && Buffer.byteLength(payload.text) > 2000000)
    throw Error("OUTPUT_LIMIT");
  process.stdout.write(JSON.stringify({ operation, page, sha256: expected, ...payload }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
