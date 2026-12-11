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

it("exports native square wrapping for supported images and preserves fallback captions", () => {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  const asset = { bytes, mime: "image/png" as const, width: 100, height: 80 };
  const image = {
    kind: "image" as const,
    id: "i",
    asset_id: "asset",
    alt: "Photo",
    wrap: "around" as const,
    placement: "left" as const,
    width_percent: 40
  };
  const after = { kind: "paragraph" as const, id: "p", text: "A paragraph beside the picture" };
  const zip = unzipSync(
    buildDocumentDocx({ ...doc, blocks: [image, after] }, new Map([["asset", asset]]))
  );
  expect(strFromU8(zip["word/document.xml"]!)).toContain('<wp:wrapSquare wrapText="bothSides"/>');
  const fallback = unzipSync(
    buildDocumentDocx(
      { ...doc, blocks: [{ ...image, caption: "Caption" }, after] },
      new Map([["asset", asset]])
    )
  );
  expect(strFromU8(fallback["word/document.xml"]!)).not.toContain("<wp:anchor");
  expect(strFromU8(fallback["word/document.xml"]!)).toContain("Caption");
});
it("exports 2000 native paragraphs and about two million characters without losing end content", () => {
  const blocks: DocumentsV2["blocks"] = Array.from({ length: 2000 }, (_, i) => ({
    id: "large-" + i,
    kind: "paragraph",
    text: "x".repeat(995) + " " + i
  }));
  const big = { ...doc, blocks };
  const plain = documentPlainText(big);
  expect(plain).toContain("x".repeat(995) + " 1999");
  const zip = unzipSync(buildDocumentDocx(big, new Map()));
  const main = strFromU8(zip["word/document.xml"]!);
  expect(main.match(/<w:p>/g)).toHaveLength(2000);
  expect(main).toContain("x".repeat(995) + " 1999");
}, 15000);
