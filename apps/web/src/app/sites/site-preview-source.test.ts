import { expect, it } from "vitest";
import { siteHtmlForPreview } from "./site-preview-source";

it("extracts only the saved revision HTML and leaves malformed projects inert", () => {
  const project = (html: string) =>
    JSON.stringify({
      format: "kosmora.site-project.v1",
      title: "Сайт",
      blocks: [],
      resources: [],
      html
    });
  const previous = "<!doctype html><html><body><h1>Первая версия</h1></body></html>";
  const current = previous.replace("Первая", "Вторая");
  expect(siteHtmlForPreview(project(previous))).toBe(previous);
  expect(siteHtmlForPreview(project(current))).toBe(current);
  expect(siteHtmlForPreview("<h1>HTML-фрагмент</h1>")).toBe("<h1>HTML-фрагмент</h1>");
  for (const broken of ["", "{", '{"format":"kosmora.site-project.v1"}', '{"html":"invented"}'])
    expect(siteHtmlForPreview(broken)).toBeNull();
});
