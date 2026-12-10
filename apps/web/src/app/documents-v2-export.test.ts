import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { instantiateDocumentTemplate } from "@cosmora/core";
import type { DocumentsV2 } from "@cosmora/contracts";
import { buildDocumentDocx, documentPlainText } from "./documents-v2-export";
const doc: DocumentsV2 = {
  ...instantiateDocumentTemplate({ template_id: "blank", template_revision: 1, title: "<Тест>" }),
  id: "doc",
  revision: 1,
  page_chrome: { header: "Верх", footer: "Низ", page_numbers: true },
  blocks: [
    { id: "h", kind: "heading", level: 1, text: "Заголовок" },
    {
      id: "p",
      kind: "paragraph",
      text: "A & Б\nДалее",
      spans: [{ start_utf16: 0, end_utf16: 1, style: { bold: true } }]
    },
    { id: "list", kind: "paragraph", text: "Пункт", list_kind: "number" },
    { id: "table", kind: "table", rows: [["1", "2"]] },
    { id: "break", kind: "page_break" }
  ]
};
describe("editable DOCX and text exports", () => {
  it("writes native paragraphs, formatting, tables, numbering, page breaks and page chrome", () => {
    const zip = unzipSync(buildDocumentDocx(doc, new Map()));
    const main = strFromU8(zip["word/document.xml"]!);
    expect(main).toContain("A</w:t>");
    expect(main).toContain("&amp;");
    expect(main).toContain("<w:tbl>");
    expect(main).toContain('w:type="page"');
    expect(main).toContain("<w:numPr>");
    expect(strFromU8(zip["word/numbering.xml"]!)).toContain("decimal");
    expect(strFromU8(zip["word/footer1.xml"]!)).toContain('w:instr=" PAGE "');
    expect(strFromU8(zip["docProps/core.xml"]!)).toContain("&lt;Тест&gt;");
    expect(documentPlainText(doc)).toContain("1. Пункт");
    expect(documentPlainText(doc)).toContain("1\t2");
  });
  it("fails closed for missing pictures and embeds local PNG parts", () => {
    const withImage: DocumentsV2 = {
      ...doc,
      blocks: [{ kind: "image", id: "i", asset_id: "asset", alt: "Photo", caption: "Caption" }]
    };
    expect(() => buildDocumentDocx(withImage, new Map())).toThrow("EXPORT_IMAGE_UNAVAILABLE");
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const zip = unzipSync(
      buildDocumentDocx(
        withImage,
        new Map([["asset", { bytes, mime: "image/png", width: 20, height: 10 }]])
      )
    );
    expect(zip["word/media/image1.png"]).toEqual(bytes);
    expect(strFromU8(zip["word/document.xml"]!)).toContain('r:embed="rIdImage1"');
  });
});
