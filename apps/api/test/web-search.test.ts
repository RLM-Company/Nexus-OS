import { expect, it } from "vitest";
import { WebSearch } from "../src/web-search.js";
import { registerWebSearchRoutes } from "../src/web-search.js";
import Fastify from "fastify";

it("bounds search results and never follows provider links or redirects", async () => {
  const calls: string[] = [];
  const search = new WebSearch("http://search:8080", (url, options) => {
    calls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
    expect(options?.redirect).toBe("error");
    return Promise.resolve(
      new Response(
        JSON.stringify({
          results: [
            { title: "<b>Docs</b>", url: "https://example.org/docs", content: "Text" },
            { title: "Duplicate", url: "https://example.org/docs?utm_medium=ref#top" },
            null,
            { title: "Loopback", url: "http://127.0.0.1/" },
            { title: "Local", url: "http://service.internal/" },
            { title: "Port", url: "https://example.org:8080/docs" },
            { title: "Attack", url: "javascript:alert(1)" },
            { title: "Credential", url: "https://user:password@example.org/" }
          ]
        })
      )
    );
  });
  const result = await search.search("TypeScript docs");
  expect(result.result_count).toBe(8);
  expect(result.items).toEqual([
    { title: "Docs", url: "https://example.org/docs", snippet: "Text" }
  ]);
  expect(calls).toHaveLength(1);
  expect(new URL(calls[0]!).searchParams.get("q")).toBe("TypeScript docs");
  expect(() => new WebSearch("https://example.org")).toThrow();
  await expect(new WebSearch().search("query")).rejects.toThrow();
});

it("allows a fixed DuckDuckGo engine for the first-party browser without changing default search", async () => {
  const calls: string[] = [];
  const search = new WebSearch("http://search:8080", (url) => {
    calls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
    return Promise.resolve(new Response(JSON.stringify({ results: [] })));
  });
  await search.search("Kosmora", undefined, "duckduckgo");
  await search.search("Kosmora");
  expect(new URL(calls[0]!).searchParams.get("engines")).toBe("duckduckgo");
  expect(new URL(calls[1]!).searchParams.has("engines")).toBe(false);
});

it("HTTP search accepts only the supported fixed engine and returns unavailable instead of fake results", async () => {
  const app = Fastify();
  registerWebSearchRoutes(app, new WebSearch());
  try {
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/web-search",
          payload: { q: "test", engine: "duckduckgo" }
        })
      ).statusCode
    ).toBe(503);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/web-search",
          payload: { q: "test", engine: "https://untrusted.example/" }
        })
      ).statusCode
    ).toBe(400);
  } finally {
    await app.close();
  }
});

it("does not present a blocked upstream engine as a successful empty search", async () => {
  const search = new WebSearch("http://search:8080", () =>
    Promise.resolve(
      new Response(
        JSON.stringify({ results: [], unresponsive_engines: [["duckduckgo", "blocked"]] })
      )
    )
  );
  await expect(search.search("query")).rejects.toThrow("Search unavailable");
  await expect(search.search("query", undefined, "duckduckgo")).rejects.toThrow(
    "Search unavailable"
  );
});

it("uses the optional fixed fallback once while preserving query parameters", async () => {
  const calls: URL[] = [];
  const search = new WebSearch(
    "http://search:8080",
    (url) => {
      const target = new URL(
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url
      );
      calls.push(target);
      return Promise.resolve(
        Response.json(
          calls.length === 1
            ? { results: [], unresponsive_engines: [["engine", "unavailable"]] }
            : { results: [{ title: "Evidence", url: "https://example.org/evidence" }] }
        )
      );
    },
    true
  );
  const result = await search.search("evidence", undefined, undefined, { language: "en" });
  expect(result.items[0]?.url).toBe("https://example.org/evidence");
  expect(calls.map((url) => url.searchParams.get("engines"))).toEqual([null, "duckduckgo"]);
  expect(calls.map((url) => url.searchParams.get("language"))).toEqual(["en", "en"]);
});

it("does not fallback or publish results when a caller aborts during fetch", async () => {
  const controller = new AbortController();
  let calls = 0;
  const search = new WebSearch(
    "http://search:8080",
    () => {
      calls++;
      controller.abort();
      return Promise.resolve(Response.json({ results: [] }));
    },
    true
  );
  await expect(search.search("query", controller.signal)).rejects.toThrow();
  expect(calls).toBe(1);
});
