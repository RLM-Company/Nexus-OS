import { describe, expect, it } from "vitest";
import { Value } from "typebox/value";
import { CreateManagerWorkSchema, SiteDesignBriefSchema } from "@cosmora/contracts";

const brief = {
  template: "portfolio",
  direction: "editorial",
  palette: { background: "#f7eee3", text: "#35231e", accent: "#9b493c" },
  typography: "serif",
  density: "compact",
  references: [{ kind: "image", label: "local.png", note: "Контрастный заголовок, светлый фон." }]
};
describe("Sites design brief contract", () => {
  it("accepts bounded design preferences in both website modes", () => {
    expect(Value.Check(SiteDesignBriefSchema, brief)).toBe(true);
    const request = {
      client_request_id: "sites-design-1",
      goal: "Create a site",
      worker_role: "analyst"
    };
    for (const output_contract of [
      { kind: "website", design: brief },
      { kind: "website", design: brief, page_slugs: ["about"] },
      { kind: "website" }
    ])
      expect(Value.Check(CreateManagerWorkSchema, { ...request, output_contract })).toBe(true);
  });
  it("refuses arbitrary colors, binary image fields and oversized reference lists", () => {
    expect(
      Value.Check(SiteDesignBriefSchema, {
        ...brief,
        palette: { ...brief.palette, accent: "url(x)" }
      })
    ).toBe(false);
    expect(
      Value.Check(SiteDesignBriefSchema, {
        ...brief,
        references: [{ ...brief.references[0], image_bytes: "AAAA" }]
      })
    ).toBe(false);
    expect(
      Value.Check(SiteDesignBriefSchema, {
        ...brief,
        references: Array.from({ length: 7 }, () => brief.references[0])
      })
    ).toBe(false);
    expect(
      Value.Check(SiteDesignBriefSchema, {
        ...brief,
        references: [{ kind: "link", label: "bad", note: "bad", url: "javascript:alert(1)" }]
      })
    ).toBe(false);
  });
});

describe("Sites revision scope", () => {
  it("accepts a pinned HTML/CSS source and rejects traversal or arbitrary scripts", () => {
    const request = {
      client_request_id: "sites-revision-1",
      goal: "Change title",
      worker_role: "architect"
    };
    for (const path of ["index.html", "about.html", "styles.css"])
      expect(
        Value.Check(CreateManagerWorkSchema, {
          ...request,
          output_contract: { kind: "website", edit_file: { path, input: "p{}" } }
        })
      ).toBe(true);
    for (const path of ["../index.html", "app.js", "resources/x.txt"])
      expect(
        Value.Check(CreateManagerWorkSchema, {
          ...request,
          output_contract: { kind: "website", edit_file: { path, input: "p{}" } }
        })
      ).toBe(false);
  });
});
