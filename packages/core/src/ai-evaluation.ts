export type EvaluationObservation = {
  case_id: string;
  input_sha256: string;
  mode: "baseline" | "candidate";
  evidence: "fixture" | "recorded";
  criteria: Record<string, boolean>;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost: { amount: number; currency: "USD" | "RUB" } | null;
};

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
const tokens = (n: unknown) => n === null || (finite(n) && Number.isSafeInteger(n));
const isArray = (value: unknown): boolean => Array.isArray(value);
const quantile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1]!;
};

function validate(o: EvaluationObservation) {
  if (
    !o ||
    typeof o.case_id !== "string" ||
    !o.case_id.trim() ||
    o.case_id.length > 128 ||
    typeof o.input_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(o.input_sha256) ||
    !["baseline", "candidate"].includes(o.mode) ||
    !["fixture", "recorded"].includes(o.evidence) ||
    !finite(o.latency_ms) ||
    !tokens(o.input_tokens) ||
    !tokens(o.output_tokens) ||
    !o.criteria ||
    typeof o.criteria !== "object" ||
    Array.isArray(o.criteria) ||
    Object.keys(o.criteria).length < 1 ||
    Object.keys(o.criteria).length > 32 ||
    Object.entries(o.criteria).some(
      ([key, value]) => !key.trim() || key.length > 128 || typeof value !== "boolean"
    ) ||
    (o.cost !== null &&
      (!o.cost || !finite(o.cost.amount) || !["USD", "RUB"].includes(o.cost.currency)))
  )
    throw new Error("Invalid evaluation observation");
}

function summarize(rows: EvaluationObservation[]) {
  const costs: Partial<Record<"USD" | "RUB", number>> = {};
  let knownCost = 0;
  let knownTokens = 0;
  let input = 0;
  let output = 0;
  for (const row of rows) {
    if (row.cost) {
      knownCost++;
      costs[row.cost.currency] = (costs[row.cost.currency] ?? 0) + row.cost.amount;
    }
    if (row.input_tokens !== null && row.output_tokens !== null) {
      knownTokens++;
      input += row.input_tokens;
      output += row.output_tokens;
    }
  }
  return {
    cases: rows.length,
    fully_passed: rows.filter((row) => Object.values(row.criteria).every(Boolean)).length,
    p50_ms: quantile(
      rows.map((row) => row.latency_ms),
      0.5
    ),
    p95_ms: quantile(
      rows.map((row) => row.latency_ms),
      0.95
    ),
    known_cost_cases: knownCost,
    recorded_cost_by_currency: costs,
    known_token_cases: knownTokens,
    recorded_input_tokens: knownTokens === rows.length ? input : null,
    recorded_output_tokens: knownTokens === rows.length ? output : null
  };
}

/** Offline paired comparisons. No provider calls; observations must come from the caller.
 * A fixture result is never promoted to measured provider acceptance. */
export function evaluatePairedAI(
  observations: readonly EvaluationObservation[],
  limits = { maxLatencyRatio: 1.1, maxCostRatio: 1.05 }
) {
  if (
    !isArray(observations) ||
    observations.length < 2 ||
    observations.length > 2000 ||
    !finite(limits.maxLatencyRatio) ||
    !finite(limits.maxCostRatio)
  )
    throw new Error("Invalid evaluation bounds");
  const cases = new Map<string, Partial<Record<"baseline" | "candidate", EvaluationObservation>>>();
  for (const o of observations) {
    validate(o);
    const pair = cases.get(o.case_id) ?? {};
    if (pair[o.mode]) throw new Error("Duplicate evaluation observation");
    pair[o.mode] = o;
    cases.set(o.case_id, pair);
  }
  const baseline: EvaluationObservation[] = [];
  const candidate: EvaluationObservation[] = [];
  const regressions: { case_id: string; criterion: string }[] = [];
  const costRegressions: string[] = [];
  const unknownCosts: string[] = [];
  for (const [id, pair] of cases) {
    const a = pair.baseline;
    const b = pair.candidate;
    if (
      !a ||
      !b ||
      a.input_sha256 !== b.input_sha256 ||
      a.evidence !== b.evidence ||
      Object.keys(a.criteria).sort().join("\0") !== Object.keys(b.criteria).sort().join("\0")
    )
      throw new Error("Unpaired or incompatible evaluation case: " + id);
    baseline.push(a);
    candidate.push(b);
    for (const key of Object.keys(a.criteria))
      if (a.criteria[key] && !b.criteria[key]) regressions.push({ case_id: id, criterion: key });
    if (!a.cost || !b.cost || a.cost.currency !== b.cost.currency) unknownCosts.push(id);
    else if (b.cost.amount > a.cost.amount * limits.maxCostRatio) costRegressions.push(id);
  }
  const before = summarize(baseline);
  const after = summarize(candidate);
  const fixture = baseline.some((row) => row.evidence === "fixture");
  const latencyRegression = after.p95_ms > before.p95_ms * limits.maxLatencyRatio;
  const failed = regressions.length > 0 || costRegressions.length > 0 || latencyRegression;
  const incomplete =
    fixture ||
    unknownCosts.length > 0 ||
    before.known_token_cases !== before.cases ||
    after.known_token_cases !== after.cases;
  return {
    evidence: fixture ? "contains_fixtures" : "recorded_observations",
    status: failed ? "FAIL" : incomplete ? "INCOMPLETE" : "PASS",
    baseline: before,
    candidate: after,
    quality_regressions: regressions,
    cost_regressions: costRegressions,
    cost_unavailable_or_incomparable: unknownCosts,
    latency_regression: latencyRegression,
    limits
  };
}
