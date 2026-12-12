import { describe, expect, it } from "vitest";
import { parseSpendPolicy, quoteSpend } from "../src/account-settings/spend-policy.js";
import {
  estimateSpendScenario,
  type SpendScenarioRow
} from "../src/account-settings/spend-scenario.js";

const at = Date.parse("2026-12-12T00:00:00Z");
const rate = {
  provider: "fixture",
  model: "fixture-model",
  meter: "model_tokens",
  rate_micros: 10,
  verified_at: "2026-12-01T00:00:00Z",
  valid_until: "2027-01-01T00:00:00Z",
  reference: "synthetic arithmetic only"
};
const policy = parseSpendPolicy(
  JSON.stringify({
    currency: "RUB",
    global_limit_micros: 10000,
    owner_limit_micros: 1000,
    run_limit_micros: 100,
    rates: [rate, { ...rate, meter: "media:image", rate_micros: 17 }]
  })
)!;
const row: SpendScenarioRow = {
  provider: rate.provider,
  model: rate.model,
  meter: "model_tokens",
  units_per_call: 1,
  calls: 3
};

describe("offline cost scenarios", () => {
  it("uses the same per-call upward rounding as monetary admission", () => {
    expect(quoteSpend(policy, { ...row, units: 1 }, at).ceiling_micros).toBe(1);
    expect(
      estimateSpendScenario(
        policy,
        [row, { ...row, meter: "media:image", units_per_call: 2, calls: 4 }],
        at
      )
    ).toMatchObject({
      currency: "RUB",
      calls: 7,
      unknown_calls: 0,
      known_subtotal_micros: 139,
      total_micros: 139,
      invoice_reconciled: false
    });
  });
  it("keeps unknown and expired rates separate from the known subtotal", () => {
    expect(estimateSpendScenario(policy, [row, { ...row, model: "unknown" }], at)).toMatchObject({
      calls: 6,
      unknown_calls: 3,
      known_subtotal_micros: 3,
      total_micros: null
    });
    expect(estimateSpendScenario(policy, [row], Date.parse(rate.valid_until))).toMatchObject({
      unknown_calls: 3,
      total_micros: null
    });
    expect(estimateSpendScenario(policy, [row], Date.parse(rate.verified_at) - 1)).toMatchObject({
      unknown_calls: 3,
      total_micros: null
    });
  });
  it("rejects malformed workloads instead of hiding arithmetic failures", () => {
    for (const calls of [0, -1, 0.1, NaN, 1_000_001])
      expect(() => estimateSpendScenario(policy, [{ ...row, calls }], at)).toThrow(
        "INVALID_SPEND_SCENARIO"
      );
    expect(() => estimateSpendScenario(policy, [row], NaN)).toThrow("INVALID_SPEND_SCENARIO");
    expect(() =>
      estimateSpendScenario(
        policy,
        Array.from({ length: 129 }, () => row),
        at
      )
    ).toThrow("INVALID_SPEND_SCENARIO");
  });
});
