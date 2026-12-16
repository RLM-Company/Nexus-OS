import { describe, expect, it } from "vitest";
import {
  simulateEconomics,
  simulateServiceCostStress,
  type EconomicsInput
} from "./economics-model";

// Synthetic inputs only, not proposed commercial prices.
const scenario: EconomicsInput = {
  paid_users: 100,
  free_users: 200,
  subscription_minor: 10000,
  paid_user_cost_minor: 3000,
  free_user_cost_minor: 500,
  fixed_cost_minor: 50000,
  payment_fee_bps: 300,
  refund_bps: 500,
  turnover_tax_bps: 600
};
describe("monthly scenario arithmetic", () => {
  it("separates receipts, costs, refunds, fees and turnover assumptions", () => {
    expect(simulateEconomics(scenario)).toMatchObject({
      gross_minor: 1000000,
      refunds_minor: 50000,
      net_receipts_minor: 950000,
      payment_fees_minor: 30000,
      modeled_turnover_tax_minor: 57000,
      service_cost_minor: 400000,
      fixed_cost_minor: 50000,
      total_cost_minor: 537000,
      modeled_result_minor: 413000,
      contribution_minor: 5630,
      conservative_break_even_users: 27,
      result_margin_bps: 4347
    });
  });
  it("does not invent a margin or break-even for zero revenue", () => {
    expect(simulateEconomics({ ...scenario, subscription_minor: 0 })).toMatchObject({
      net_receipts_minor: 0,
      result_margin_bps: null,
      conservative_break_even_users: null,
      modeled_result_minor: -450000
    });
  });
  it("rounds positive deductions upward and rejects malformed inputs", () => {
    const result = simulateEconomics({
      ...scenario,
      paid_users: 1,
      subscription_minor: 101,
      payment_fee_bps: 1,
      refund_bps: 1,
      turnover_tax_bps: 1
    });
    expect(result).toMatchObject({
      refunds_minor: 1,
      payment_fees_minor: 1,
      modeled_turnover_tax_minor: 1
    });
    for (const value of [-1, 0.1, NaN, Infinity, 10001])
      expect(() => simulateEconomics({ ...scenario, refund_bps: value })).toThrow(
        "INVALID_SCENARIO_INPUT"
      );
  });
});

it("models an explicit service-cost stress without changing the base scenario", () => {
  const result = simulateServiceCostStress(scenario, 2500);
  expect(result.base.modeled_result_minor).toBe(413000);
  expect(result.stressed.service_cost_minor).toBe(500000);
  expect(result.stressed.modeled_result_minor).toBe(313000);
  expect(result.result_delta_minor).toBe(-100000);
  expect(simulateServiceCostStress(scenario, 0).result_delta_minor).toBe(0);
  expect(() => simulateServiceCostStress(scenario, -1)).toThrow("INVALID_SCENARIO_INPUT");
});

it("applies stress after validating input caps and rounds each unit upward", () => {
  const input = {
    ...scenario,
    paid_users: 2,
    free_users: 3,
    paid_user_cost_minor: 100_000_000,
    free_user_cost_minor: 1
  };
  const result = simulateServiceCostStress(input, 1);
  expect(result.base.service_cost_minor).toBe(200_000_003);
  expect(result.stressed.service_cost_minor).toBe(200_020_006);
  expect(result.result_delta_minor).toBe(-20_003);
  expect(() =>
    simulateServiceCostStress({ ...input, free_user_cost_minor: 100_000_001 }, 1)
  ).toThrow("INVALID_SCENARIO_INPUT");
  expect(() => simulateServiceCostStress(input, 100_001)).toThrow("INVALID_SCENARIO_INPUT");
});
