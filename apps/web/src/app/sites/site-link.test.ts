import { expect, it } from "vitest";
import { siteLink } from "./site-link";
it("resolves fragments, relative links and queries without moving the editor to another origin", () => {
  expect(siteLink("./about.html?from=hero#%D0%B4%D0%BE%D0%BC", "index.html")).toEqual({
    path: "about.html",
    fragment: "дом"
  });
  expect(siteLink("#order", "shop.html")).toEqual({ path: "shop.html", fragment: "order" });
  for (const url of [
    "https://example.org",
    "//example.org",
    "#%ZZ",
    "/path",
    "mailto:info@example.org"
  ])
    expect(siteLink(url, "index.html")).toBeNull();
});
