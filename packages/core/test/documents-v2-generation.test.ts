import { describe, expect, it } from "vitest";
import type { DocumentsV2 } from "@cosmora/contracts";
import { instantiateDocumentTemplate } from "../src/documents-v2-templates.js";
import {
  applyDocumentSectionProposal,
  buildDocumentPlanPrompt,
  buildDocumentSectionPrompt,
  generationTargets,
  parseDocumentGenerationPlan,
  parseDocumentSectionProposal
} from "../src/documents-v2-generation.js";

const document: DocumentsV2 = {
  ...instantiateDocumentTemplate({
    template_id: "academic-essay",
    template_revision: 1,
    title: "Тест",
    formatting_locked: true
  }),
  id: "doc",
  revision: 1
};
const targets = generationTargets(document);
const rows = targets.map((target) => ({
  block_id: target.block_id,
  heading: target.heading,
  instruction: "Подготовить черновик"
}));
const blockId = targets[0]!.block_id;
describe("Documents V2 generation boundary", () => {
  it("binds a plan to existing editable targets and document revision", () => {
    const plan = parseDocumentGenerationPlan(document, rows);
    expect(plan.sections).toHaveLength(3);
    expect(buildDocumentPlanPrompt(document, "Тема").input).toContain(blockId);
    expect(buildDocumentSectionPrompt(document, plan, blockId, "Тема").input).toContain(blockId);
    expect(() => parseDocumentGenerationPlan(document, [...rows].reverse())).toThrow();
    expect(() =>
      buildDocumentSectionPrompt({ ...document, revision: 2 }, plan, blockId, "Тема")
    ).toThrow("DOCUMENT_GENERATION_STALE");
    expect(() =>
      parseDocumentGenerationPlan(
        document,
        rows.map((row) => ({ ...row, tool: "execute" }))
      )
    ).toThrow();
  });
  it("preserves layout, style, other blocks and source provenance", () => {
    const proposal = parseDocumentSectionProposal(document, blockId, {
      block_id: blockId,
      paragraphs: ["Первый абзац", "Второй абзац"]
    });
    const saved = applyDocumentSectionProposal(document, proposal, { replaceExisting: false });
    expect(saved.page_layout).toEqual(document.page_layout);
    expect(saved.default_style).toEqual(document.default_style);
    expect(saved.template_ref).toEqual(document.template_ref);
    expect(saved.formatting_locked).toBe(true);
    expect(saved.blocks.find((block) => block.id === blockId)).toMatchObject({
      text: "Первый абзац\n\nВторой абзац"
    });
    expect(saved.blocks.filter((block) => block.id !== blockId)).toEqual(
      document.blocks.filter((block) => block.id !== blockId)
    );
    expect(() =>
      applyDocumentSectionProposal({ ...document, revision: 2 }, proposal, {
        replaceExisting: true
      })
    ).toThrow("DOCUMENT_GENERATION_STALE");
    expect(() =>
      applyDocumentSectionProposal({ ...saved, id: "doc", revision: 1 }, proposal, {
        replaceExisting: false
      })
    ).toThrow("DOCUMENT_GENERATION_REPLACE_REQUIRES_APPROVAL");
  });
  it("rejects tool-shaped, oversized and misbound results", () => {
    expect(() =>
      parseDocumentSectionProposal(document, blockId, { block_id: "other", paragraphs: ["test"] })
    ).toThrow();
    expect(() =>
      parseDocumentSectionProposal(document, blockId, {
        block_id: blockId,
        paragraphs: ["a".repeat(3001)]
      })
    ).toThrow();
    expect(() =>
      parseDocumentSectionProposal(document, blockId, {
        block_id: blockId,
        paragraphs: ["test"],
        citations: []
      })
    ).toThrow();
  });
});
