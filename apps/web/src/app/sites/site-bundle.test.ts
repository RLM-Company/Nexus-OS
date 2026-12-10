import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { generatedSiteProject, parseSiteProject, siteProjectFiles, sitePageForPreview, validSitePageSlugs } from "./site-project";
import { createSiteProjectArchive, readSiteProjectArchive } from "./site-project-archive";

const doc = (title: string, body: string) => "<!doctype html><html><head><title>" + title + "</title></head><body>" + body + "</body></html>";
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
    expect(siteProjectFiles(project).map((file) => file.path)).toEqual(["index.html", "about.html", "styles.css"]);
    expect(sitePageForPreview(project, "about.html")).toContain("<style>h1 { color: red; }</style>");
    const archive = createSiteProjectArchive(source);
    const entries = unzipSync(archive);
    expect(strFromU8(entries["styles.css"]!)).toBe(files[2]!.content);
    expect(strFromU8(entries["about.html"]!)).toContain('href="styles.css"');
    expect(readSiteProjectArchive(archive)).toBe(source);
  });
  it("refuses missing, extra, duplicate and unrequested files", () => {
    for (const candidate of [files.slice(0, 2), [...files, files[0]!], [...files.slice(0, 2), { name: "wrong.css", content: "p{}" }]])
      expect(() => generatedSiteProject(candidate, ["about"], "Студия")).toThrow("INVALID_WEBSITE_RESULT");
  });
  it("rejects unresolved page links, active markup and unsupported stylesheet syntax", () => {
    for (const body of ['<a href="missing.html">Нет</a>', '<button onclick="doIt()">x</button>', '<script>bad()</script>', '<form>...</form>']) {
      const bad = [{ ...files[0]!, content: doc("Главная", body) }, ...files.slice(1)];
      expect(() => generatedSiteProject(bad, ["about"], "Студия")).toThrow("INVALID_WEBSITE_RESULT");
    }
    for (const css of ['@import "https://example.com/a.css";', 'body { background:url(https://example.com/a.png); }', '</style><script>bad()</script>'])
      expect(() => generatedSiteProject([...files.slice(0, 2), { name: "styles.css", content: css }], ["about"], "Студия")).toThrow("INVALID_WEBSITE_RESULT");
  });
  it("validates the owner's bounded page plan", () => {
    expect(validSitePageSlugs(["about", "contact"])).toBe(true);
    for (const slugs of [[], ["index"], ["../about"], ["About"], ["about", "about"], ["a", "b", "c", "d", "e", "f"]])
      expect(validSitePageSlugs(slugs)).toBe(false);
  });
});
