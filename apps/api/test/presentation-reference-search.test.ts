import { openDatabase, PresentationStore, runMigrations } from "@cosmora/db";
import type { IdentityContext } from "@cosmora/contracts";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerPresentationReferenceSearchRoutes } from "../src/presentation-reference-search-routes.js";
import { WebSearch } from "../src/web-search.js";

it("searches images through the configured engine and rejects foreign decks and off-platform links", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  const calls: string[] = [];
  try {
    await runMigrations(db);
    const decks = new PresentationStore(db.sqlite);
    const deck = decks.create("alice", "Private deck text");
    const search = new WebSearch("http://search:8080", (input) => {
      calls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            results: [
              {
                title: "Design",
                url: "https://www.pinterest.com/pin/123/",
                img_src: "https://i.pinimg.com/example.jpg"
              },
              { title: "Off platform", url: "https://example.org/" },
              { title: "Fake domain", url: "https://pinterest.com.example.org/" },
              { title: "Internal", url: "http://127.0.0.1/" }
            ]
          })
        )
      );
    });
    registerPresentationReferenceSearchRoutes(
      app,
      decks,
      search,
      (request) =>
        ({
          owner_id: request.headers["x-fixture-owner"] === "bob" ? "bob" : "alice"
        }) as IdentityContext
    );
    const url = `/api/v1/presentations/${deck.id}/references/search`;
    const payload = { query: "Swiss slides", platform: "pinterest" };
    expect(
      (await app.inject({ method: "POST", url, payload, headers: { "x-fixture-owner": "bob" } }))
        .statusCode
    ).toBe(404);
    expect(calls).toHaveLength(0);
    const response = await app.inject({ method: "POST", url, payload });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      items: [
        {
          title: "Design",
          url: "https://www.pinterest.com/pin/123/",
          image_url: "https://i.pinimg.com/example.jpg"
        }
      ]
    });
    expect(response.json<{ items: unknown[] }>().items).toHaveLength(1);
    expect(calls).toHaveLength(1);
    const sent = new URL(calls[0]!);
    expect(sent.searchParams.get("categories")).toBe("images");
    expect(sent.searchParams.get("q")).toBe("Swiss slides site:pinterest.com");
  } finally {
    await app.close();
    db.close();
  }
});
