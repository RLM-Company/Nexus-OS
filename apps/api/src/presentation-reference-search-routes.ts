import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import { PresentationError, type PresentationStore } from "@cosmora/db";
import { Type } from "typebox";
import type { WebSearch } from "./web-search.js";

const domains = {
  all: "",
  pinterest: "site:pinterest.com",
  behance: "site:behance.net",
  dribbble: "site:dribbble.com",
  instagram: "site:instagram.com"
} as const;
type Platform = keyof typeof domains;

export function registerPresentationReferenceSearchRoutes(
  app: FastifyInstance,
  decks: PresentationStore,
  search: WebSearch,
  identityFor: (request: FastifyRequest) => IdentityContext
): void {
  app.post<{ Params: { id: string }; Body: { query: string; platform: Platform } }>(
    "/api/v1/presentations/:id/references/search",
    {
      bodyLimit: 4096,
      schema: {
        params: Type.Object({ id: Type.String({ format: "uuid" }) }),
        body: Type.Object(
          {
            query: Type.String({ minLength: 1, maxLength: 180 }),
            platform: Type.Union([
              Type.Literal("all"),
              Type.Literal("pinterest"),
              Type.Literal("behance"),
              Type.Literal("dribbble"),
              Type.Literal("instagram")
            ])
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        decks.get(identityFor(request).owner_id, request.params.id);
      } catch (error) {
        if (error instanceof PresentationError && error.code === "NOT_FOUND")
          return reply.code(404).send({ error: { code: "NOT_FOUND" } });
        throw error;
      }
      const query = request.body.query.trim();
      if (!query || !Object.hasOwn(domains, request.body.platform))
        return reply.code(400).send({ error: { code: "INVALID_QUERY" } });
      // Only a user-entered query is sent; never include the private project text.
      const platform = request.body.platform;
      const scoped = [query, domains[platform]].filter(Boolean).join(" ");
      try {
        const result = await search.search(scoped, undefined, undefined, {
          category: "images",
          limit: 16
        });
        // A provider can ignore site: filters. Enforce selected platform on source links.
        const domain = domains[platform].slice(5);
        const items = result.items.filter((item) => {
          if (!domain) return true;
          const host = new URL(item.url).hostname.toLowerCase();
          return host === domain || host.endsWith(`.${domain}`);
        });
        return { query, platform, searched_at: result.searched_at, items };
      } catch {
        return reply.code(503).send({ error: { code: "REFERENCE_SEARCH_UNAVAILABLE" } });
      }
    }
  );
}
