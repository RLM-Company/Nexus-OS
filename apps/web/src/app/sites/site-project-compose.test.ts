import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  addSiteBlock,
  editSiteSection,
  isSiteProject,
  removeSiteBlock
} from "./site-project-compose";
import { createSiteProjectArchive, readSiteProjectArchive } from "./site-project-archive";
import { parseSiteProject } from "./site-project";

const source = JSON.stringify(
  {
    format: "kosmora.site-project.v1",
    title: "Сайт игры",
    blocks: [
      {
        id: "section-1",
        title: "Главный экран",
        html: "<section><h1>Космический курьер</h1><p>Доставь груз за 60 секунд.</p></section>"
      },
      {
        id: "section-2",
        title: "Механика",
        html: "<section><h2>Механика</h2><p>Гравитация и прыжки.</p></section>"
      }
    ],
    resources: [{ name: "poster.png", media_type: "image/png", data_base64: "iVBORw0KGgo=" }],
    html: '<!doctype html><html><head><meta charset="utf-8"><style>p{color:#222}</style></head><body><section><h1>Космический курьер</h1><p>Доставь груз за 60 секунд.</p></section><section><h2>Механика</h2><p>Гравитация и прыжки.</p></section></body></html>'
  },
  null,
  2
);

describe("addressable site sections", () => {
  it("changes one section and updates the document; neighbours stay byte-identical", () => {
    const before = parseSiteProject(source);
    const result = editSiteSection(source, "section-2", {
      title: "Новая механика",
      html: "<section><h2>Механика</h2><p>Гравитация и прыжки, 45 секунд.</p></section>"
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.blocks[0]).toEqual(before.blocks[0]);
    expect(result.project.blocks[1]?.title).toBe("Новая механика");
    // The stored document now contains the new markup, not the old one.
    expect(result.project.html).toContain("45 секунд");
    expect(result.project.html).not.toContain("Гравитация и прыжки.</p></section><section");
    expect(result.project.html).toContain("<style>p{color:#222}</style>");
    // The unchanged section markup survives byte-identically.
    expect(result.project.html).toContain(before.blocks[0]!.html);
    expect(result.project.resources).toEqual(before.resources);
  });

  it("keeps the document untouched when only the title changes", () => {
    const before = parseSiteProject(source).html;
    const result = editSiteSection(source, "section-1", {
      title: "Первый экран",
      html: parseSiteProject(source).blocks[0]!.html
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.html).toBe(before);
    expect(result.project.blocks[0]?.title).toBe("Первый экран");
  });

  it("rejects unknown sections and ambiguous fragments without overwriting", () => {
    expect(editSiteSection(source, "missing", { title: "x", html: "<p>y</p>" })).toMatchObject({
      ok: false,
      error: "BLOCK_NOT_FOUND"
    });
    const base = JSON.parse(source) as { html: string; blocks: Array<{ html: string }> };
    // The document itself carries the section fragment twice: the replacement
    // would be ambiguous, so it is refused and nothing is overwritten.
    const duplicated = JSON.stringify({
      ...base,
      html: base.html.replace("</body>", (base.blocks[0]?.html ?? "") + "</body>")
    });
    expect(
      editSiteSection(duplicated, "section-1", { title: "x", html: "<p>y</p>" })
    ).toMatchObject({ ok: false, error: "AMBIGUOUS_SECTION" });
    expect(parseSiteProject(duplicated).blocks).toHaveLength(2);
  });

  it("rejects markup that breaks the publishable document", () => {
    expect(
      editSiteSection(source, "section-1", {
        title: "x",
        html: "<p>привет" + "<scr" + "ipt>bad()</scr" + "ipt></p>"
      })
    ).toMatchObject({ ok: false, error: "RESULT_INVALID" });
  });

  it("appends and removes sections with the document kept consistent", () => {
    const added = addSiteBlock(source);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.project.blocks).toHaveLength(3);
    expect(added.project.html).toContain("Новый раздел сайта.");
    const removed = removeSiteBlock(added.json, "section-3");
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.project.blocks).toHaveLength(2);
    expect(removed.project.html).not.toContain("Новый раздел сайта.");
    expect(removed.project.html).toContain("Механика");
    expect(removeSiteBlock(source, "missing")).toMatchObject({ ok: false });
    expect(
      removeSiteBlock(
        (JSON.parse(source) as { blocks: unknown[] }).blocks.length === 1 ? source : removeSingle(),
        "section-1"
      )
    ).toMatchObject({ ok: false, error: "LAST_SECTION" });
    function removeSingle() {
      return JSON.stringify(
        {
          ...(JSON.parse(source) as { blocks: Array<unknown> }),
          blocks: [(JSON.parse(source) as { blocks: Array<unknown> }).blocks[0]]
        },
        null,
        2
      );
    }
  });
});

describe("site project export archive", () => {
  it("round-trips project.json and keeps the publication document", () => {
    const bytes = createSiteProjectArchive(source);
    const restored = readSiteProjectArchive(bytes);
    expect(restored).toBe(source);
    const project = parseSiteProject(restored);
    expect(project.html).toContain("Космический курьер");
    expect(project.resources[0]?.name).toBe("poster.png");
  });

  it("rejects corrupted archives, wrong entries and invalid project JSON", () => {
    expect(() => readSiteProjectArchive(new Uint8Array())).toThrow("INVALID_SITE_ARCHIVE");
    expect(() =>
      readSiteProjectArchive(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]))
    ).toThrow("INVALID_SITE_ARCHIVE");
    const wrongEntry = zipSync({ "index.html": strToU8("<p>x</p>") });
    expect(() => readSiteProjectArchive(wrongEntry)).toThrow("INVALID_SITE_ARCHIVE");
    const badProject = zipSync({
      "project.json": strToU8('{"format":"kosmora.site-project.v1"}')
    });
    expect(() => readSiteProjectArchive(badProject)).toThrow("INVALID_SITE_ARCHIVE");
    const duplicate = zipSync({
      "project.json": strToU8(source),
      "copy/project.json": strToU8(source)
    });
    // Foreign names and inconsistent bundles are no longer accepted.
    expect(() => readSiteProjectArchive(duplicate)).toThrow("INVALID_SITE_ARCHIVE");
  });

  it("detects a site project draft without throwing on arbitrary text", () => {
    expect(isSiteProject(source)).toBe(true);
    expect(isSiteProject("<p>просто html</p>")).toBe(false);
    expect(isSiteProject("{broken json")).toBe(false);
    expect(isSiteProject("")).toBe(false);
  });
});
