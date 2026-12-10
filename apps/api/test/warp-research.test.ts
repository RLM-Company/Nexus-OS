/* eslint-disable @typescript-eslint/require-await -- Controlled local transport fixtures. */
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { ResearchCoordinator } from "../src/research/research-coordinator.js";
import { ResearchPageReader, ResearchRobotsCache } from "../src/research/page-reader.js";
import { ResearchStore } from "../src/research/research-store.js";
import { planWarpBatch } from "../src/research/warp-read.js";
const candidates = ["https://example.org/a", "https://example.net/b", "https://example.com/c"].map(
  (url) => ({ url, title: "Alpha tariff", snippet: "Alpha price" })
);
it("limits batches by successful-source capacity, host and exclusions", () => {
  expect(planWarpBatch(candidates, 0, 2, () => true)).toEqual(candidates.slice(0, 2));
  expect(planWarpBatch(candidates, 0, 8, (c) => c !== candidates[1])).toEqual(
    candidates.slice(0, 1)
  );
  expect(
    planWarpBatch(
      [candidates[0]!, { url: "https://example.org/other" }, candidates[1]!],
      0,
      8,
      () => true
    )
  ).toHaveLength(1);
});
for (const cancel of [false, true]) {
  it(
    cancel
      ? "drains cancellation without saving late sources"
      : "overlaps three pages and commits citations in rank order",
    async () => {
      const db = new DatabaseSync(":memory:");
      db.exec(readFileSync(new URL("../src/research/migration.sql", import.meta.url), "utf8"));
      const store = new ResearchStore(db);
      const pending = new Map<string, () => void>();
      let peak = 0;
      const reader = new ResearchPageReader({
        resolver: async () => [{ address: "93.184.216.34", family: 4 as const }],
        transport: async (url) => {
          if (url.pathname === "/robots.txt") return { status: 404, contentType: "", body: "" };
          await new Promise<void>((resolve) => {
            pending.set(url.href, resolve);
            peak = Math.max(peak, pending.size);
          });
          pending.delete(url.href);
          return {
            status: 200,
            contentType: "text/plain",
            body: "Alpha tariff: monthly price is 50 rubles, with clearly stated official terms."
          };
        }
      });
      const coordinator = new ResearchCoordinator(
        store,
        {
          configured: true,
          search: async (query) => ({
            query,
            searched_at: "2026-12-08T00:00:00Z",
            items: candidates
          })
        },
        reader,
        undefined,
        undefined,
        () => true
      );
      try {
        const run = store.create(
          "owner",
          "actor",
          "project",
          "Alpha tariff price",
          undefined,
          false,
          undefined,
          false,
          "deep_search"
        );
        expect(coordinator.launch(run)).toBe(true);
        await vi.waitFor(() => expect(pending.size).toBe(3));
        const ranked = store.get(run.id, "owner")!.candidates;
        if (cancel) coordinator.cancel(run.id, "owner");
        // Finish in reverse ranking order, but persist in original order.
        for (const item of [...ranked].reverse()) pending.get(item.url)?.();
        if (cancel) {
          await coordinator.stop();
          expect(store.get(run.id, "owner")).toMatchObject({
            status: "cancelled",
            sources: [],
            next_index: 0
          });
        } else {
          await vi.waitFor(() => expect(store.get(run.id, "owner")?.status).toBe("completed"));
          const final = store.get(run.id, "owner")!;
          expect(final.sources.map((s) => s.url)).toEqual(ranked.map((s) => s.url));
          expect(final.sources.map((s) => s.status)).toEqual(["read", "duplicate", "duplicate"]);
          expect(final.sources[1]?.duplicate_of).toBe("S1");
          expect(final.activity?.read_attempts).toBe(3);
          expect(final.activity?.warp).toMatchObject({
            completed_batches: 1,
            parallel_batches: 1,
            max_batch_size: 3
          });
          expect(final.activity?.warp?.read_wall_ms).toBeGreaterThanOrEqual(0);
        }
        expect(peak).toBe(3);
      } finally {
        for (const release of pending.values()) release();
        await coordinator.stop();
        db.close();
      }
    }
  );
}
it("caches only robots within a session, rechecks DNS, respects path and expires policy", async () => {
  let now = 0,
    dns = 0,
    robots = 0,
    pages = 0;
  const cache = new ResearchRobotsCache(() => now);
  const reader = new ResearchPageReader({
    resolver: async () => {
      dns++;
      return [{ address: "93.184.216.34", family: 4 as const }];
    },
    transport: async (url) => {
      if (url.pathname === "/robots.txt") {
        robots++;
        return {
          status: 200,
          contentType: "text/plain",
          body: "User-agent: *\nDisallow: /blocked"
        };
      }
      pages++;
      return { status: 200, contentType: "text/plain", body: "public page" };
    }
  });
  const signal = new AbortController().signal;
  await reader.read("https://example.org/a", signal, cache);
  await reader.read("https://example.org/b", signal, cache);
  await expect(reader.read("https://example.org/blocked", signal, cache)).rejects.toMatchObject({
    code: "ROBOTS_DENIED"
  });
  expect({ dns, robots, pages }).toEqual({ dns: 3, robots: 1, pages: 2 });
  now = 31000;
  await reader.read("https://example.org/c", signal, cache);
  await reader.read("https://example.org/d", signal, new ResearchRobotsCache(() => now));
  expect({ dns, robots, pages }).toEqual({ dns: 5, robots: 3, pages: 4 });
});
