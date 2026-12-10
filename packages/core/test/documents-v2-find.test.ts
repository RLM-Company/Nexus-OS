import { describe, expect, it } from "vitest";
import type { DocumentsV2 } from "@cosmora/contracts";
import { instantiateDocumentTemplate } from "../src/documents-v2-templates.js";
import { findDocumentText, replaceDocumentMatches } from "../src/documents-v2-find.js";
const doc: DocumentsV2 = {
  ...instantiateDocumentTemplate({ template_id: "blank", template_revision: 1, title: "Search" }),
  id: "doc",
  revision: 1,
  blocks: [
    {
      id: "a",
      kind: "paragraph",
      text: "foo keep foo",
      spans: [{ start_utf16: 4, end_utf16: 8, style: { bold: true } }]
    },
    { id: "b", kind: "heading", level: 1, text: "foo" }
  ]
};
describe("document exact find and replace", () => {
  it("preserves text styles between replaced ranges", () => {
    const result = replaceDocumentMatches(doc, "foo", "longer");
    expect(result.replaced).toBe(3);
    expect(result.document.blocks[0]).toMatchObject({
      text: "longer keep longer",
      spans: [{ start_utf16: 7, end_utf16: 11, style: { bold: true } }]
    });
    expect(doc.blocks[0]).toMatchObject({ text: "foo keep foo" });
  });
  it("protects cited and locked styled blocks", () => {
    const locked = { ...doc, formatting_locked: true };
    expect(replaceDocumentMatches(locked, "foo", "x")).toMatchObject({ replaced: 1, skipped: 2 });
    const protectedDoc: DocumentsV2 = {
      ...doc,
      citations: [
        {
          id: "citation",
          block_id: "b",
          anchor: {
            source_id: "s",
            source_revision: 1,
            page: 1,
            fragment_id: "f",
            fragment_sha256: "a".repeat(64),
            start_utf16: 0,
            end_utf16: 3,
            quote: "foo"
          }
        }
      ]
    };
    expect(replaceDocumentMatches(protectedDoc, "foo", "x")).toMatchObject({
      replaced: 2,
      skipped: 1
    });
  });
  it("bounds search and refuses truncated replacement", () => {
    const large: DocumentsV2 = {
      ...doc,
      blocks: Array.from({ length: 2000 }, (_, i) => ({
        id: "b" + i,
        kind: "paragraph",
        text: "x".repeat(995) + " foo"
      }))
    };
    const result = findDocumentText(large, "foo");
    expect(result.matches).toHaveLength(1000);
    expect(result.truncated).toBe(true);
    expect(() => replaceDocumentMatches(large, "foo", "z")).toThrow("DOCUMENT_EDIT_MATCH_LIMIT");
    expect(replaceDocumentMatches(large, "foo", "z", result.matches[0]).replaced).toBe(1);
  });
});
