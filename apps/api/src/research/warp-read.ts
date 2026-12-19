import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
/** WARP: independent, read-only work in bounded batches. No model calls. */
export const WARP_READ_CONCURRENCY = 3;
export type ReadOutcome<T = string> = PromiseSettledResult<T>;

/** Re-evaluate only at batch boundaries: never preempt or increase the hard cap. */
export function adaptiveWarpConcurrency(
  deep: boolean,
  activeRuns: number,
  remainingMs: number,
  requestBudgetMs: number,
  attempt: number
): number {
  if (!deep || remainingMs <= requestBudgetMs) return 1;
  if (activeRuns > 1 || attempt > 1) return 2;
  return WARP_READ_CONCURRENCY;
}

/** Pure, bounded memoization, owned by a single research attempt. */
export class WarpSourceIdentityCache {
  private readonly entries = new Map<string, string>();
  private hits = 0;
  get hitCount(): number {
    return this.hits;
  }
  get(url: string): string {
    const cached = this.entries.get(url);
    if (cached !== undefined) {
      this.hits++;
      return cached;
    }
    const digest = createHash("sha256").update(url).digest("hex");
    if (this.entries.size >= 32) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(url, digest);
    return digest;
  }
}

export interface PreparedWarpPage {
  text: string;
  digest: string;
}

/** Prepare necessary local work as each read finishes, not as another network request. */
export function prepareWarpPage(text: string): PreparedWarpPage {
  return { text, digest: createHash("sha256").update(text).digest("hex") };
}

/**
 * Contiguous prefix only: preserve the existing ranked order and stop before
 * a skipped/reused candidate or a second page on the same host.
 * Reserve no more slots than the remaining successful-source budget.
 */
export function planWarpBatch<T extends { url: string }>(
  candidates: readonly T[],
  start: number,
  remaining: number,
  eligible: (candidate: T) => boolean,
  concurrency = WARP_READ_CONCURRENCY
): T[] {
  const count = Math.max(0, Math.min(WARP_READ_CONCURRENCY, concurrency, remaining));
  const result: T[] = [];
  const hosts = new Set<string>();
  for (let i = start; i < candidates.length && result.length < count; i++) {
    const candidate = candidates[i]!;
    if (!eligible(candidate)) break;
    const host = new URL(candidate.url).hostname.toLowerCase();
    if (hosts.has(host)) break;
    hosts.add(host);
    result.push(candidate);
  }
  return result;
}

/** All started requests drain before return, even if a sibling fails. */
export async function readWarpBatch<T extends { url: string }, V = string>(
  batch: readonly T[],
  read: (candidate: T) => Promise<V>,
  signal: AbortSignal
): Promise<{ outcomes: Map<string, ReadOutcome<V>>; wall_ms: number; sum_read_ms: number }> {
  signal.throwIfAborted();
  if (batch.length > WARP_READ_CONCURRENCY) throw Error("WARP_READ_LIMIT");
  // The outcome map must have exactly one entry per admitted read.
  if (new Set(batch.map((candidate) => candidate.url)).size !== batch.length)
    throw Error("WARP_DUPLICATE_SOURCE");
  const started = performance.now();
  let sum = 0;
  const results = await Promise.allSettled(
    batch.map(async (candidate) => {
      signal.throwIfAborted();
      const at = performance.now();
      try {
        return await read(candidate);
      } finally {
        sum += Math.max(0, performance.now() - at);
      }
    })
  );
  return {
    outcomes: new Map(batch.map((candidate, index) => [candidate.url, results[index]!])),
    wall_ms: Math.round(Math.max(0, performance.now() - started)),
    sum_read_ms: Math.round(sum)
  };
}
