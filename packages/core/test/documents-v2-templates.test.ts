import { describe, expect, it } from "vitest";
import {
  instantiateDocumentTemplate,
  listDocumentTemplates
} from "../src/documents-v2-templates.js";
import { validateDocumentsV2 } from "../src/documents-v2.js";

describe("Documents V2 built-in templates", () => {
  it("instantiates every catalog entry with valid stable block IDs and explicit provenance", () => {
    const catalog = listDocumentTemplates();
    expect(catalog).toHaveLength(7);
    for (const template of catalog) {
      const input = {
        template_id: template.id,
        template_revision: template.revision,
        title: "Новый документ"
      };
      const draft = instantiateDocumentTemplate(input);
      expect(validateDocumentsV2({ ...draft, id: "doc", revision: 1 })).toEqual([]);
      expect(draft.template_ref).toEqual({ id: template.id, revision: template.revision });
      expect(draft.citations).toEqual([]);
      expect(draft.formatting_locked).toBe(false);
      expect(instantiateDocumentTemplate(input)).toEqual(draft);
      expect(
        draft.blocks
          .filter((block) => block.kind === "paragraph")
          .every((block) => block.text === "")
      ).toBe(true);
    }
  });

  it("isolates catalog and draft mutations and permits explicit style locking", () => {
    const entry = listDocumentTemplates().find((item) => item.id === "academic-essay")!;
    entry.default_style.font_pt = 20;
    const input = {
      template_id: entry.id,
      template_revision: entry.revision,
      title: "Эссе",
      formatting_locked: true
    };
    const draft = instantiateDocumentTemplate(input);
    expect(draft.default_style.font_pt).toBe(14);
    expect(draft.formatting_locked).toBe(true);
    draft.page_layout.margin_left_mm = 99;
    expect(instantiateDocumentTemplate(input).page_layout.margin_left_mm).toBe(30);
  });

  it("rejects unknown versions and empty titles", () => {
    expect(() =>
      instantiateDocumentTemplate({ template_id: "blank", template_revision: 2, title: "Test" })
    ).toThrow("DOCUMENT_TEMPLATE_NOT_FOUND");
    expect(() =>
      instantiateDocumentTemplate({ template_id: "blank", template_revision: 1, title: " " })
    ).toThrow("INVALID_DOCUMENT_TITLE");
  });
});
