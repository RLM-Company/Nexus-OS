// Paired, offline benchmark of the actual base and candidate routing implementations.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const baseline = process.argv[2];
const output = process.argv[3];
assert.ok(baseline && output, "Usage: node scripts/bench-routing.mjs <base checkout> <report>");
const load = async (root) => {
  const url = (file) => pathToFileURL(resolve(root, "packages/model-gateway/src", file)).href;
  const { ModelRegistry } = await import(url("model-registry.ts"));
  const { ModelRouter } = await import(url("router.ts"));
  return { ModelRegistry, ModelRouter };
};
const [base, candidate] = await Promise.all([load(baseline), load(".")]);
const makeEntry = (index) => ({
  provider_id: "synthetic-" + String(index % 8),
  model_id: "model-" + String(index).padStart(4, "0"),
  aliases: ["manager"],
  protocol: "openai-compatible",
  status: index % 4 === 0 ? "disabled" : "active",
  roles: ["manager"],
  task_types: ["project_chat"],
  capabilities: { streaming: true, structured_output: true, tool_calling: false, vision: false },
  context_window_tokens: 32000,
  max_output_tokens: 4000,
  quality_tier: 1 + (index % 5),
  latency_tier: 1 + (index % 5),
  pricing:
    index % 7 === 0
      ? null
      : { currency: "USD", input_per_million_tokens: 1, output_per_million_tokens: 4 },
  privacy: { confidential_compatible: false, training_usage: "unknown", retention: "unknown" },
  source: {
    kind: "authorized_discovery",
    verified_at: "2026-01-01T00:00:00.000Z",
    valid_until: "2099-01-01T00:00:00.000Z",
    reference: "synthetic"
  }
});
const cases = ["balanced", "quality", "latency", "cost"].flatMap((optimize_for) =>
  [null, { currency: "USD", amount: 0.01 }].map((max_cost) => ({
    role: "manager",
    task_type: "project_chat",
    preferred_provider: null,
    preferred_model_alias: "manager",
    required_features: ["streaming"],
    confidential: false,
    estimated_input_tokens: 2000,
    max_output_tokens: 1000,
    max_cost,
    optimize_for
  }))
);
const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(4));
};
const rows = [];
for (const size of [8, 64, 256, 1024]) {
  const document = {
    schema_version: 1,
    registry_version: "synthetic",
    generated_at: "2026-01-01T00:00:00.000Z",
    entries: Array.from({ length: size }, (_, i) => makeEntry(i))
  };
  const make = ({ ModelRegistry, ModelRouter }) =>
    new ModelRouter(new ModelRegistry(document, { now: () => Date.parse("2026-12-12") }));
  const routers = [make(base), make(candidate)];
  const results = routers.map((router) => cases.map((request) => router.resolve(request)));
  assert.deepEqual(results[1], results[0], "Route semantics changed");
  const samples = [[], []];
  for (let round = -2; round < 12; round++) {
    for (const arm of round % 2 === 0 ? [0, 1] : [1, 0]) {
      const start = performance.now();
      for (let repeat = 0; repeat < 20; repeat++)
        for (const request of cases) routers[arm].resolve(request);
      const perRequest = (performance.now() - start) / (20 * cases.length);
      if (round >= 0) samples[arm].push(perRequest);
    }
  }
  rows.push({
    registry_entries: size,
    compared_cases: cases.length,
    identical_result_sha256: createHash("sha256")
      .update(JSON.stringify(results[0]))
      .digest("hex"),
    baseline: { p50_ms: percentile(samples[0], 0.5), p95_ms: percentile(samples[0], 0.95) },
    candidate: { p50_ms: percentile(samples[1], 0.5), p95_ms: percentile(samples[1], 0.95) }
  });
}
const report = {
  schema: "kosmora.routing-benchmark.v1",
  candidate_sha: process.env.GITHUB_SHA ?? null,
  baseline_sha: process.env.KOSMORA_BENCH_BASE_SHA ?? null,
  synthetic: true,
  node: process.version,
  model_calls: 0,
  external_requests: 0,
  measured_scope: "CPU route selection only; no provider latency or token savings asserted",
  samples_per_arm: 12,
  rows
};
writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
