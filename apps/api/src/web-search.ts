import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { canonicalResearchUrl } from "@cosmora/core";
import { validatePublicHost } from "./research/page-reader.js";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  image_url?: string;
}
export interface WebSearchOptions {
  limit?: number;
  language?: string;
  timeRange?: "day" | "month" | "year";
  category?: "general" | "images";
}

export class WebSearch {
  readonly #origin: string;
  readonly #fetch: typeof fetch;
  constructor(
    origin = "",
    fetchImplementation: typeof fetch = fetch,
    private readonly engineFallback = false
  ) {
    if (origin && !["http://search:8080", "http://127.0.0.1:8080"].includes(origin))
      throw new Error("Invalid internal search origin");
    this.#origin = origin;
    this.#fetch = fetchImplementation;
  }
  get configured() {
    return this.#origin !== "";
  }
  async search(
    query: string,
    signal?: AbortSignal,
    engine?: "duckduckgo",
    options: WebSearchOptions = {}
  ): Promise<{ query: string; searched_at: string; items: SearchResult[]; result_count?: number }> {
    if (!this.configured || !query.trim() || query.length > 240)
      throw new Error("Search unavailable");
    const limit = options.limit ?? 5;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20)
      throw Error("Invalid search limit");
    if (options.language && !/^[a-z]{2}(?:-[A-Z]{2})?$/.test(options.language))
      throw Error("Invalid search language");
    if (options.timeRange && !["day", "month", "year"].includes(options.timeRange))
      throw Error("Invalid search time range");
    if (options.category && !["general", "images"].includes(options.category))
      throw Error("Invalid search category");
    const params = new URLSearchParams({
      q: query.trim(),
      format: "json",
      categories: options.category ?? "general",
      safesearch: "1"
    });
    if (engine && options.category === "images") throw Error("Invalid image search engine");
    if (engine) params.set("engines", engine);
    if (options.language) params.set("language", options.language);
    if (options.timeRange) params.set("time_range", options.timeRange);
    const deadline = AbortSignal.timeout(12_000);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      return await this.#searchOnce(params, combined, engine, options.category, limit);
    } catch (error) {
      // Read-only, opt-in fallback through the same configured SearXNG instance.
      // Never change a specifically selected engine or retry an aborted request.
      if (!this.engineFallback || engine || options.category === "images" || combined.aborted)
        throw error;
      params.set("engines", "duckduckgo");
      return this.#searchOnce(params, combined, "duckduckgo", options.category, limit);
    }
  }

  async #searchOnce(
    params: URLSearchParams,
    signal: AbortSignal,
    engine: "duckduckgo" | undefined,
    category: WebSearchOptions["category"],
    limit: number
  ) {
    signal.throwIfAborted();
    const response = await this.#fetch(`${this.#origin}/search?${params}`, {
      redirect: "error",
      signal
    });
    if (signal.aborted) {
      await response.body?.cancel().catch(() => undefined);
      signal.throwIfAborted();
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("Search unavailable");
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        size += value.length;
        if (size > 400_000) {
          await reader.cancel();
          throw new Error("Search response too large");
        }
        parts.push(value);
      }
    } finally {
      if (signal.aborted) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as {
      results?: Array<{
        title?: unknown;
        url?: unknown;
        content?: unknown;
        img_src?: unknown;
      }>;
      unresponsive_engines?: unknown;
    };
    if (!Array.isArray(body.results)) throw new Error("Invalid search response");
    if (
      body.results.length === 0 &&
      Array.isArray(body.unresponsive_engines) &&
      body.unresponsive_engines.some(
        (entry: unknown) =>
          Array.isArray(entry) &&
          typeof entry[0] === "string" &&
          (engine === undefined || entry[0] === engine)
      )
    )
      throw new Error("Search unavailable");
    const items: SearchResult[] = [];
    const seen = new Set<string>();
    for (const item of body.results) {
      if (
        !item ||
        typeof item.url !== "string" ||
        item.url.length > 1500 ||
        typeof item.title !== "string"
      )
        continue;
      try {
        const url = canonicalResearchUrl(item.url);
        if (!url || seen.has(url)) continue;
        validatePublicHost(new URL(url).hostname);
        seen.add(url);
        const clean = (value: string, limit: number) =>
          value
            .replace(/<[^>]*>/g, "")
            .split("")
            .map((character) =>
              character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? " " : character
            )
            .join("")
            .slice(0, limit);
        let imageUrl: string | undefined;
        if (
          category === "images" &&
          typeof item.img_src === "string" &&
          item.img_src.length <= 1500
        ) {
          try {
            const candidate = canonicalResearchUrl(item.img_src);
            if (candidate) {
              validatePublicHost(new URL(candidate).hostname);
              imageUrl = candidate;
            }
          } catch {
            // Unsafe or malformed image links are never offered.
          }
        }
        items.push({
          url,
          ...(imageUrl ? { image_url: imageUrl } : {}),
          title: clean(item.title, 180),
          snippet: clean(typeof item.content === "string" ? item.content : "", 700)
        });
        if (items.length >= limit) break;
      } catch {
        /* Ignore malformed links from the external engine. */
      }
    }
    return {
      query: params.get("q")!,
      searched_at: new Date().toISOString(),
      items,
      result_count: body.results.length
    };
  }
}
export function registerWebSearchRoutes(app: FastifyInstance, search: WebSearch) {
  app.get("/api/v1/web-search/status", () => ({ configured: search.configured }));
  app.post<{ Body: { q: string; engine?: "duckduckgo" } & WebSearchOptions }>(
    "/api/v1/web-search",
    {
      schema: {
        body: Type.Object(
          {
            q: Type.String({ minLength: 1, maxLength: 240 }),
            engine: Type.Optional(Type.Literal("duckduckgo")),
            limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
            category: Type.Optional(Type.Union([Type.Literal("general"), Type.Literal("images")])),
            language: Type.Optional(Type.String({ pattern: "^[a-z]{2}(-[A-Z]{2})?$" })),
            timeRange: Type.Optional(
              Type.Union([Type.Literal("day"), Type.Literal("month"), Type.Literal("year")])
            )
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      try {
        const { query, searched_at, items } = await search.search(
          request.body.q,
          undefined,
          request.body.engine,
          request.body
        );
        return { query, searched_at, items };
      } catch {
        return reply.code(503).send({
          error: {
            code: "SEARCH_UNAVAILABLE",
            message: "Поиск сейчас недоступен. Попробуйте позже."
          }
        });
      }
    }
  );
}
