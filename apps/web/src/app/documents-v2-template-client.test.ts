import { describe, expect, it } from "vitest";
import { listDocumentTemplates } from "@cosmora/core";
import {
  documentsBase,
  parseTemplateSections,
  templateInput
} from "./documents-v2-template-client";

describe("documents template client", () => {
  it("encodes project scope and preserves template defaults", () => {
    expect(documentsBase("a/b")).toContain("/a%2Fb/");
    const original = listDocumentTemplates()[0]!;
    const input = templateInput(original);
    input.default_style.font_pt = 20;
    expect(original.default_style.font_pt).not.toBe(20);
    expect(input.references).toEqual([]);
  });
  it("creates deterministic section identifiers without pretending to extract styling", () => {
    expect(parseTemplateSections(" Введение\n\nВывод ")).toEqual([
      { id: "section-1", heading: "Введение" },
      { id: "section-2", heading: "Вывод" }
    ]);
    expect(() => parseTemplateSections("a".repeat(201))).toThrow();
    expect(() => parseTemplateSections(Array(41).fill("a").join("\n"))).toThrow();
  });
});
