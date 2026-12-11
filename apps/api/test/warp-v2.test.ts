import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createResearchPassageSelector } from "@cosmora/core";
import {
  adaptiveWarpConcurrency,
  planWarpBatch,
  prepareWarpPage,
  readWarpBatch,
  WarpSourceIdentityCache
} from "../src/research/warp-read.js";

it("reduces contention and retry fanout without raising the hard limit", () => {
  expect(adaptiveWarpConcurrency(false, 1, 90000, 9000, 1)).toBe(1);
  expect(adaptiveWarpConcurrency(true, 1, 90000, 9000, 1)).toBe(3);
  expect(adaptiveWarpConcurrency(true, 2, 90000, 9000, 1)).toBe(2);
  expect(adaptiveWarpConcurrency(true, 1, 90000, 9000, 2)).toBe(2);
  expect(adaptiveWarpConcurrency(true, 1, 9000, 9000, 1)).toBe(1);
});

it("memoizes only exact URL identities, with bounded attempt-local lifetime", () => {
  const cache = new WarpSourceIdentityCache();
  const url = "https://example.org/a";
  const digest = createHash("sha256").update(url).digest("hex");
  expect(cache.get(url)).toBe(digest);
  expect(cache.get(url)).toBe(digest);
  expect(cache.hitCount).toBe(1);
  const other = new WarpSourceIdentityCache();
  expect(other.get(url)).toBe(digest);
  expect(other.hitCount).toBe(0);
  for (let n = 0; n < 32; n++) cache.get("https://example.org/" + n);
  expect(cache.get(url)).toBe(digest);
  expect(cache.hitCount).toBe(1);
});

it("prepares completed reads before their slower siblings while preserving order", async () => {
  const candidates = ["https://example.org/a", "https://example.net/b"].map((url) => ({ url }));
  const batch = planWarpBatch(candidates, 0, 2, () => true);
  const release = new Map<string, (text: string) => void>();
  const prepared: string[] = [];
  const task = readWarpBatch(
    batch,
    async ({ url }) => {
      const text = await new Promise<string>((resolve) => release.set(url, resolve));
      prepared.push(url);
      return prepareWarpPage(text);
    },
    new AbortController().signal
  );
  release.get(candidates[1]!.url)!("second page");
  await vi.waitFor(() => expect(prepared).toEqual([candidates[1]!.url]));
  release.get(candidates[0]!.url)!("first page");
  const result = await task;
  expect([...result.outcomes.keys()]).toEqual(candidates.map(({ url }) => url));
  expect(result.outcomes.get(candidates[0]!.url)).toEqual({
    status: "fulfilled",
    value: {
      text: "first page",
      digest: createHash("sha256").update("first page").digest("hex")
    }
  });
});

it("preserves literal excerpts, rank ties, stop words and per-question isolation", () => {
  const alpha = "Alpha tariff and alpha price are described in this official public paragraph.";
  const beta = "Beta policy and beta requirements are described in this second public paragraph.";
  const both = "Alpha tariff and beta policy appear together in this comparative public paragraph.";
  const text = [alpha, beta, both, alpha, "short"].join("\n");
  const selectAlpha = createResearchPassageSelector("What ALPHA tariff");
  const selectBeta = createResearchPassageSelector("Beta policy");
  expect(selectAlpha(text)).toEqual([alpha, both]);
  expect(selectBeta(text)).toEqual([beta, both]);
  expect(selectAlpha(text)).toEqual([alpha, both]);
  expect(createResearchPassageSelector("what where")(text)).toEqual([alpha, beta, both]);
});

it("rejects duplicate source identities before starting any read", async () => {
  const read = vi.fn(() => Promise.resolve("unused"));
  const url = "https://example.org/a";
  await expect(
    readWarpBatch([{ url }, { url }], read, new AbortController().signal)
  ).rejects.toThrow("WARP_DUPLICATE_SOURCE");
  expect(read).not.toHaveBeenCalled();
});

it("drains started siblings after cancellation and admits no pre-aborted batch", async () => {
  const controller = new AbortController();
  const candidates = [{ url: "https://example.org/a" }, { url: "https://example.net/b" }];
  const release = new Map<string, () => void>();
  const read = vi.fn(async ({ url }: { url: string }) => {
    await new Promise<void>((resolve) => release.set(url, resolve));
    controller.signal.throwIfAborted();
    return url;
  });
  const result = readWarpBatch(candidates, read, controller.signal);
  controller.abort();
  release.get(candidates[1]!.url)!();
  release.get(candidates[0]!.url)!();
  const settled = await result;
  expect([...settled.outcomes.values()].map((outcome) => outcome.status)).toEqual([
    "rejected",
    "rejected"
  ]);
  await expect(readWarpBatch(candidates, read, controller.signal)).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(2);
});
