import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import {
  generatedSiteProject,
  parseSiteProject,
  siteProjectFiles,
  sitePageForPreview,
  validSitePageSlugs,
  replaceSiteSourceFile
} from "./site-project";
import { createSiteProjectArchive, readSiteProjectArchive } from "./site-project-archive";

const doc = (title: string, body: string) =>
  "<!doctype html><html><head><title>" + title + "</title></head><body>" + body + "</body></html>";
const files = [
  { name: "index.html", content: doc("Главная", '<h1>Главная</h1><a href="about.html">О нас</a>') },
  { name: "about.html", content: doc("О нас", '<h1>О нас</h1><a href="index.html">Главная</a>') },
  { name: "styles.css", content: "h1 { color: red; }" }
];

describe("S04 generated static site bundle", () => {
  it("derives exact source files and shared preview CSS", () => {
    const source = generatedSiteProject(files, ["about"], "Студия");
    const project = parseSiteProject(source);
    expect(project.html).toBe(files[0]!.content);
    expect(project.pages?.[0]?.html).toBe(files[1]!.content);
    expect(siteProjectFiles(project).map((file) => file.path)).toEqual([
      "index.html",
      "about.html",
      "styles.css"
    ]);
    expect(sitePageForPreview(project, "about.html")).toContain(
      "<style>h1 { color: red; }</style>"
    );
    const archive = createSiteProjectArchive(source);
    const entries = unzipSync(archive);
    expect(strFromU8(entries["styles.css"]!)).toBe(files[2]!.content);
    expect(strFromU8(entries["about.html"]!)).toContain('href="styles.css"');
    expect(readSiteProjectArchive(archive)).toBe(source);
  });
  it("refuses missing, extra, duplicate and unrequested files", () => {
    for (const candidate of [
      files.slice(0, 2),
      [...files, files[0]!],
      [...files.slice(0, 2), { name: "wrong.css", content: "p{}" }]
    ])
      expect(() => generatedSiteProject(candidate, ["about"], "Студия")).toThrow(
        "INVALID_WEBSITE_RESULT"
      );
  });
  it("rejects unresolved page links, active markup and unsupported stylesheet syntax", () => {
    for (const body of [
      '<a href="missing.html">Нет</a>',
      '<button onclick="doIt()">x</button>',
      "<script>bad()</script>",
      "<form>...</form>"
    ]) {
      const bad = [{ ...files[0]!, content: doc("Главная", body) }, ...files.slice(1)];
      expect(() => generatedSiteProject(bad, ["about"], "Студия")).toThrow(
        "INVALID_WEBSITE_RESULT"
      );
    }
    for (const css of [
      '@import "https://example.com/a.css";',
      "body { background:url(https://example.com/a.png); }",
      "</style><script>bad()</script>"
    ])
      expect(() =>
        generatedSiteProject(
          [...files.slice(0, 2), { name: "styles.css", content: css }],
          ["about"],
          "Студия"
        )
      ).toThrow("INVALID_WEBSITE_RESULT");
  });
  it("validates the owner's bounded page plan", () => {
    expect(validSitePageSlugs(["about", "contact"])).toBe(true);
    for (const slugs of [
      [],
      ["index"],
      ["../about"],
      ["About"],
      ["about", "about"],
      ["a", "b", "c", "d", "e", "f"]
    ])
      expect(validSitePageSlugs(slugs)).toBe(false);
  });
});

describe("S07 canonical source replacement", () => {
  const source = generatedSiteProject(files, ["about"], "Студия");
  it("edits CSS without changing any page or block", () => {
    const before = parseSiteProject(source);
    const result = replaceSiteSourceFile(
      source,
      "styles.css",
      files[2]!.content,
      "h1 { color: blue; }"
    );
    if (!result.ok) throw Error(result.error);
    expect(result.project.html).toBe(before.html);
    expect(result.project.pages).toEqual(before.pages);
    expect(result.project.blocks).toEqual(before.blocks);
    expect(result.project.stylesheet).toBe("h1 { color: blue; }");
    expect(replaceSiteSourceFile(result.json, "styles.css", files[2]!.content, "p{}")).toEqual({
      ok: false,
      error: "STALE_FILE"
    });
  });
  it("changes additional pages without changing the main document or resources", () => {
    const before = parseSiteProject(source);
    const result = replaceSiteSourceFile(
      source,
      "about.html",
      files[1]!.content,
      doc("О компании", "<h1>Новая страница</h1>")
    );
    if (!result.ok) throw Error(result.error);
    expect(result.project.html).toBe(before.html);
    expect(result.project.resources).toEqual(before.resources);
    expect(result.project.pages?.[0]?.html).toContain("Новая страница");
  });
  it("requires explicit main block reindex, preserving other files and assigning a new block ID", () => {
    const before = parseSiteProject(source);
    const updated = doc("Главная", "<h1>Новая главная</h1>");
    expect(replaceSiteSourceFile(source, "index.html", before.html, updated)).toEqual({
      ok: false,
      error: "REINDEX_REQUIRED"
    });
    const result = replaceSiteSourceFile(source, "index.html", before.html, updated, true);
    if (!result.ok) throw Error(result.error);
    expect(result.project.blocks[0]?.id).not.toBe(before.blocks[0]?.id);
    expect(result.project.blocks[0]?.html).toBe("<h1>Новая главная</h1>");
    expect(result.project.pages).toEqual(before.pages);
    expect(result.project.stylesheet).toBe(before.stylesheet);
    expect(
      replaceSiteSourceFile(source, "index.html", before.html, "<script>bad()</script>", true).ok
    ).toBe(false);
  });
});
