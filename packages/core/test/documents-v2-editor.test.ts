import { describe, expect, it } from "vitest";
import type { DocumentsV2 } from "@cosmora/contracts";
import { instantiateDocumentTemplate } from "../src/documents-v2-templates.js";
import { prepareManualDocumentEdit } from "../src/documents-v2-editor.js";

const initial: DocumentsV2 = {
  ...instantiateDocumentTemplate({
    template_id: "blank",
    template_revision: 1,
    title: "Test",
    formatting_locked: true
  }),
  id: "doc",
  revision: 1
};
describe("manual document editing", () => {
  it("allows text, heading, table and page-break edits without changing locked formatting", () => {
    const candidate: DocumentsV2 = {
      ...initial,
      blocks: [
        { id: "heading", kind: "heading", level: 1, text: "Раздел" },
        { id: "body", kind: "paragraph", text: "Исправленный текст" },
        {
          id: "table",
          kind: "table",
          rows: [
            ["A", "B"],
            ["1", "2"]
          ]
        },
        { id: "break", kind: "page_break" }
      ]
    };
    const saved = prepareManualDocumentEdit(initial, candidate);
    expect(saved.blocks).toEqual(candidate.blocks);
    expect(saved.default_style).toEqual(initial.default_style);
    expect(saved).not.toHaveProperty("revision");
    expect(() => prepareManualDocumentEdit(initial, { ...candidate, revision: 2 })).toThrow(
      "DOCUMENT_EDIT_STALE"
    );
    expect(() =>
      prepareManualDocumentEdit(initial, { ...candidate, formatting_locked: false })
    ).toThrow("DOCUMENT_EDIT_FORMAT_LOCKED");
    expect(() =>
      prepareManualDocumentEdit(initial, {
        ...candidate,
        default_style: { ...initial.default_style, font_pt: 20 }
      })
    ).toThrow("DOCUMENT_EDIT_FORMAT_LOCKED");
  });
  it("rejects unverified assets, duplicate IDs and invalid tables", () => {
    expect(() =>
      prepareManualDocumentEdit(initial, {
        ...initial,
        blocks: [{ id: "asset", kind: "image", asset_id: "unknown", alt: "" }]
      })
    ).toThrow("DOCUMENT_EDIT_ASSET_UNVERIFIED");
    expect(() =>
      prepareManualDocumentEdit(initial, {
        ...initial,
        blocks: [...initial.blocks, ...initial.blocks]
      })
    ).toThrow("DOCUMENT_EDIT_INVALID");
    expect(() =>
      prepareManualDocumentEdit(initial, {
        ...initial,
        blocks: [{ id: "table", kind: "table", rows: [["a"], ["a", "b"]] }]
      })
    ).toThrow("DOCUMENT_EDIT_INVALID");
  });
  it("does not rewrite a cited block or introduce citation metadata", () => {
    const cited: DocumentsV2 = {
      ...initial,
      citations: [
        {
          id: "c",
          block_id: "body",
          anchor: {
            source_id: "s",
            source_revision: 1,
            page: 1,
            fragment_id: "f",
            fragment_sha256: "0".repeat(64),
            start_utf16: 0,
            end_utf16: 1,
            quote: "a"
          }
        }
      ]
    };
    expect(() =>
      prepareManualDocumentEdit(cited, {
        ...cited,
        blocks: [{ id: "body", kind: "paragraph", text: "changed" }]
      })
    ).toThrow("DOCUMENT_EDIT_PROTECTED_CITATION");
    expect(() => prepareManualDocumentEdit(cited, { ...cited, citations: [] })).toThrow(
      "DOCUMENT_EDIT_PROTECTED_METADATA"
    );
  });
});
