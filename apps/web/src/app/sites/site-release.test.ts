import { describe, expect, it } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import {
  createSiteHostingArchive,
  createSiteProjectArchive,
  readSiteProjectArchive
} from "./site-project-archive";
import { siteResourceFromBytes } from "./site-resource-upload";
import { editSiteResource, parseSiteProject, sitePageForPreview } from "./site-project";

const source = JSON.stringify({
  format: "kosmora.site-project.v1",
  title: "Тест",
  html: '<html><body><img src="resources/logo.png" alt="Logo"></body></html>',
  blocks: [],
  resources: []
});

describe("Sites release integrity", () => {
  it("imports bounded image bytes, resolves preview path, and preserves original source", () => {
    const resource = siteResourceFromBytes(
      "logo.png",
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    );
    expect(resource.media_type).toBe("image/png");
    const result = editSiteResource(source, resource);
    if (!result.ok) throw Error(result.error);
    expect(sitePageForPreview(result.project)).toContain("data:image/png;base64,");
    expect(parseSiteProject(result.json).html).toContain("resources/logo.png");
    expect(readSiteProjectArchive(createSiteProjectArchive(result.json))).toBe(result.json);
    expect(() => siteResourceFromBytes("bad.png", strToU8("<svg/>"))).toThrow();
  });
  it("separates hosting files from a verified editable backup", () => {
    const backup = createSiteProjectArchive(source);
    const original = unzipSync(backup);
    const published = unzipSync(createSiteHostingArchive(backup));
    expect(published["project.json"]).toBeUndefined();
    expect(published["README.txt"]).toBeUndefined();
    expect(published["index.html"]).toEqual(original["index.html"]);
    expect(readSiteProjectArchive(backup)).toBe(source);
    expect(() =>
      createSiteHostingArchive(zipSync({ ...original, "index.html": strToU8("wrong") }))
    ).toThrow("INVALID_SITE_ARCHIVE");
  });
  it("refuses tampered files and unexpected archive paths", () => {
    const entries = unzipSync(createSiteProjectArchive(source));
    expect(() =>
      readSiteProjectArchive(zipSync({ ...entries, "index.html": strToU8("<html>wrong</html>") }))
    ).toThrow("INVALID_SITE_ARCHIVE");
    expect(() =>
      readSiteProjectArchive(zipSync({ ...entries, "../escape.txt": strToU8("x") }))
    ).toThrow("INVALID_SITE_ARCHIVE");
    expect(() =>
      readSiteProjectArchive(zipSync({ ...entries, "INDEX.HTML": entries["index.html"]! }))
    ).toThrow("INVALID_SITE_ARCHIVE");
  });
});
