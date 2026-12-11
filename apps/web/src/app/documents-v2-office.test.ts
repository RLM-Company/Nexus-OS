import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { instantiateDocumentTemplate } from "@cosmora/core";
import type { DocumentsV2 } from "@cosmora/contracts";
import { buildDocumentDocx } from "./documents-v2-export";

it.skipIf(process.env.KOSMORA_DOCUMENTS_OFFICE_ACCEPTANCE !== "1")(
  "real LibreOffice opens native DOCX and renders Cyrillic text, table and pages",
  () => {
    const temp = mkdtempSync(join(tmpdir(), "kosmora-docx-office-"));
    try {
      const doc: DocumentsV2 = {
        ...instantiateDocumentTemplate({
          template_id: "blank",
          template_revision: 1,
          title: "Office acceptance"
        }),
        id: "office",
        revision: 1,
        page_chrome: { header: "Проверка документа", footer: "Kosmora", page_numbers: true },
        blocks: [
          { id: "h", kind: "heading", level: 1, text: "Первый раздел" },
          {
            id: "p",
            kind: "paragraph",
            text: "Сумма 42000 рублей.",
            spans: [{ start_utf16: 6, end_utf16: 11, style: { bold: true } }]
          },
          {
            id: "t",
            kind: "table",
            rows: [
              ["Показатель", "Значение"],
              ["Бюджет", "42000"]
            ]
          },
          { id: "break", kind: "page_break" },
          { id: "end", kind: "paragraph", text: "Второй раздел. Проверка конца документа." }
        ]
      };
      const input = join(temp, "native.docx");
      writeFileSync(input, buildDocumentDocx(doc, new Map()));
      execFileSync(
        "soffice",
        [
          "-env:UserInstallation=" + pathToFileURL(join(temp, "profile")).href,
          "--headless",
          "--convert-to",
          "pdf",
          "--outdir",
          temp,
          input
        ],
        { timeout: 45000, stdio: "pipe" }
      );
      const pdf = join(temp, "native.pdf");
      expect(readFileSync(pdf).subarray(0, 5).toString()).toBe("%PDF-");
      const text = execFileSync("pdftotext", [pdf, "-"], { encoding: "utf8", timeout: 10000 });
      for (const value of [
        "Первый раздел",
        "42000",
        "Показатель",
        "Бюджет",
        "Второй раздел",
        "Kosmora"
      ])
        expect(text).toContain(value);
      expect(text.split("\f").filter((page) => page.trim()).length).toBeGreaterThanOrEqual(2);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  },
  60000
);
