import { describe, expect, it } from "vitest";
import {
  addSiteBlock,
  removeSiteBlock,
  editSiteBlock,
  editSiteResource,
  parseSiteProject,
  siteProjectFiles
} from "./site-project";

const html =
  "<html><body><h1>Космический курьер</h1><p>Доставь груз за 60 секунд</p></body></html>";
const source = JSON.stringify({
  format: "kosmora.site-project.v1",
  title: "Сайт игры",
  blocks: [
    { id: "hero", title: "Главный экран", html: "<h1>Космический курьер</h1>" },
    { id: "features", title: "Механика", html: "<p>Доставь груз за 60 секунд</p>" }
  ],
  resources: [{ name: "poster.png", media_type: "image/png", data_base64: "iVBORw0KGgo=" }],
  html
});

describe("addressable site project", () => {
  it("changes one block and updates the document and preserves other blocks and resources", () => {
    const result = editSiteBlock(source, "features", {
      title: "Новая механика",
      html: "<p>Доставь груз за 45 секунд</p>"
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.blocks[0]).toEqual({
      id: "hero",
      title: "Главный экран",
      html: "<h1>Космический курьер</h1>"
    });
    expect(result.project.blocks[1]?.title).toBe("Новая механика");
    expect(result.project.resources[0]?.name).toBe("poster.png");
    expect(result.project.html).toBe(html.replace("60 секунд", "45 секунд"));
  });

  it("adds a linked resource without changing blocks", () => {
    const result = editSiteResource(source, {
      name: "rules.txt",
      media_type: "text/plain",
      data_base64: "UHJhdmlsYQ=="
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const parsed = parseSiteProject(source);
    expect(result.project.resources).toHaveLength(2);
    expect(result.project.blocks).toEqual(parsed.blocks);
  });

  it("refuses an unknown block, a script in html and a duplicate id", () => {
    const parsed = parseSiteProject(source);
    expect(editSiteBlock(source, "missing", { title: "x", html: "y" })).toMatchObject({
      ok: false,
      error: "BLOCK_NOT_FOUND"
    });
    expect(() =>
      parseSiteProject(
        JSON.stringify({
          ...JSON.parse(source),
          html: "<html><body><script>x</script></body></html>"
        })
      )
    ).toThrow("INVALID_SITE_PROJECT");
    expect(() =>
      parseSiteProject(
        JSON.stringify({
          ...JSON.parse(source),
          blocks: [parsed.blocks[0], parsed.blocks[0]]
        })
      )
    ).toThrow("INVALID_SITE_PROJECT");
  });
});

describe("S01 canonical site integrity", () => {
  it("keeps legacy drift readable but refuses an unresolvable section edit", () => {
    const legacy = JSON.stringify({
      ...parseSiteProject(source),
      html: html.replace("60 секунд", "30 секунд")
    });
    expect(parseSiteProject(legacy).html).toContain("30 секунд");
    expect(editSiteBlock(legacy, "features", { title: "Новая", html: "<p>45 секунд</p>" })).toEqual(
      {
        ok: false,
        error: "AMBIGUOUS_SECTION"
      }
    );
  });

  it("refuses edits targeting overlapping sections or fragments outside the body", () => {
    const base = parseSiteProject(source);
    const nested = JSON.stringify({
      ...base,
      blocks: [...base.blocks, { id: "inner", title: "Вложенный", html: "Космический курьер" }]
    });
    expect(editSiteBlock(nested, "hero", { title: "Новый", html: "<h1>Новый</h1>" })).toMatchObject(
      {
        ok: false,
        error: "AMBIGUOUS_SECTION"
      }
    );
    const outside = JSON.stringify({
      ...base,
      html: html.replace("<body>", "<head><title>Мета</title></head><body>"),
      blocks: [{ id: "meta", title: "Мета", html: "<title>Мета</title>" }]
    });
    expect(
      editSiteBlock(outside, "meta", { title: "Новый", html: "<title>Новый</title>" })
    ).toMatchObject({
      ok: false,
      error: "AMBIGUOUS_SECTION"
    });
  });

  it("does not reuse generated block identifiers after deletion", () => {
    const first = addSiteBlock(source);
    if (!first.ok) throw Error(first.error);
    const removed = removeSiteBlock(first.json, first.project.blocks.at(-1)!.id);
    if (!removed.ok) throw Error(removed.error);
    const second = addSiteBlock(removed.json);
    if (!second.ok) throw Error(second.error);
    expect(second.project.blocks.at(-1)?.id).toBe("section-2");
    expect(second.project.html).not.toContain('data-kosmora-block="section-1"');
  });

  it("derives page and asset inventory without duplicated editable file contents", () => {
    const project = parseSiteProject(source);
    const files = siteProjectFiles({
      ...project,
      pages: [{ slug: "about", title: "О нас", html }]
    });
    expect(files.map((file) => file.path)).toEqual([
      "index.html",
      "about.html",
      "resources/poster.png"
    ]);
    expect(files[0]?.content).toBe(project.html);
    expect(files[2]?.encoding).toBe("base64");
  });

  it("rejects dot paths and case-insensitive resource collisions", () => {
    for (const name of [".", "..", "POSTER.PNG"]) {
      expect(
        editSiteResource(source, { name, media_type: "image/png", data_base64: "iVBORw0KGgo=" })
      ).toMatchObject({ ok: false });
    }
  });
});
