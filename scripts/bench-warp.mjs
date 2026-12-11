// Node 24, synthetic I/O only; no provider credentials, user data or external requests.
import assert from "node:assert/strict";
import console from "node:console";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import {
  adaptiveWarpConcurrency,
  planWarpBatch,
  prepareWarpPage,
  readWarpBatch
} from "../apps/api/src/research/warp-read.ts";

const candidates = Array.from({ length: 6 }, (_, index) => ({
  url: "https://example" + index + ".org/page",
  text: "Synthetic evidence " + index,
  delay: [12, 24, 18, 30, 12, 24][index]
}));
async function measure(concurrency) {
  const signal = new AbortController().signal;
  const start = performance.now();
  const digests = [];
  let reads = 0;
  for (let index = 0; index < candidates.length;) {
    const batch = planWarpBatch(
      candidates,
      index,
      candidates.length - index,
      () => true,
      concurrency
    );
    const result = await readWarpBatch(
      batch,
      async (candidate) => {
        reads++;
        await setTimeout(candidate.delay, undefined, { signal });
        return prepareWarpPage(candidate.text);
      },
      signal
    );
    for (const outcome of result.outcomes.values()) {
      if (outcome.status !== "fulfilled") throw outcome.reason;
      digests.push(outcome.value.digest);
    }
    index += batch.length;
  }
  return { ms: performance.now() - start, digests, reads };
}
const expected = candidates.map(({ text }) => prepareWarpPage(text).digest);
const modes = [
  ["serial", 1],
  ["warp_v1_fixed", 3],
  ["warp_v2_uncontended", adaptiveWarpConcurrency(true, 1, 90000, 9000, 1)],
  ["warp_v2_under_contention", adaptiveWarpConcurrency(true, 2, 90000, 9000, 1)],
  ["warp_v2_near_deadline", adaptiveWarpConcurrency(true, 1, 9000, 9000, 1)]
];
const samples = Object.fromEntries(modes.map(([name]) => [name, []]));
for (let round = 0; round < 12; round++) {
  for (let offset = 0; offset < modes.length; offset++) {
    const [name, concurrency] = modes[(round + offset) % modes.length];
    const result = await measure(concurrency);
    assert.deepEqual(result.digests, expected);
    assert.equal(result.reads, candidates.length);
    samples[name].push(result.ms);
  }
}
function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2));
}
console.log(
  JSON.stringify(
    {
      synthetic: true,
      sample_count_per_mode: 12,
      external_requests: 0,
      model_calls: 0,
      actual_provider_tokens: null,
      actual_provider_cost: null,
      identical_ordered_digests: true,
      simulated_contention_only: true,
      configured_concurrency: Object.fromEntries(modes),
      reads_per_sample: candidates.length,
      timings: Object.fromEntries(
        Object.entries(samples).map(([name, values]) => [
          name,
          { p50_ms: percentile(values, 0.5), p95_ms: percentile(values, 0.95) }
        ])
      )
    },
    null,
    2
  )
);
