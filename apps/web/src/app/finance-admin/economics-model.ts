/** Monthly scenario only. Integer kopecks, rates in basis points. */
export type EconomicsInput = {
  paid_users: number;
  free_users: number;
  subscription_minor: number;
  paid_user_cost_minor: number;
  free_user_cost_minor: number;
  fixed_cost_minor: number;
  payment_fee_bps: number;
  refund_bps: number;
  turnover_tax_bps: number;
};

const integer = (value: number, max: number): bigint => {
  if (!Number.isSafeInteger(value) || value < 0 || value > max)
    throw Error("INVALID_SCENARIO_INPUT");
  return BigInt(value);
};
const asNumber = (value: bigint): number => {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))
    throw Error("SCENARIO_OVERFLOW");
  return Number(value);
};
const ceil = (value: bigint, divisor: bigint) => (value + divisor - 1n) / divisor;

export function simulateEconomics(input: EconomicsInput) {
  return calculateScenario(input, 0n);
}

function calculateScenario(input: EconomicsInput, increase: bigint) {
  const paid = integer(input.paid_users, 1_000_000);
  const free = integer(input.free_users, 1_000_000);
  const price = integer(input.subscription_minor, 100_000_000);
  // Cap user inputs before applying stress. Derived costs may exceed the input cap.
  const serviceCost = (cost: number) =>
    ceil(integer(cost, 100_000_000) * (10_000n + increase), 10_000n);
  const paidCost = serviceCost(input.paid_user_cost_minor);
  const freeCost = serviceCost(input.free_user_cost_minor);
  const fixed = integer(input.fixed_cost_minor, 1_000_000_000_000);
  const feeRate = integer(input.payment_fee_bps, 10_000);
  const refundRate = integer(input.refund_bps, 10_000);
  const taxRate = integer(input.turnover_tax_bps, 10_000);
  const gross = paid * price;
  const refunds = ceil(gross * refundRate, 10_000n);
  const net = gross - refunds;
  const fees = ceil(gross * feeRate, 10_000n);
  const tax = ceil(net * taxRate, 10_000n);
  const service = paid * paidCost + free * freeCost;
  const expenses = fees + tax + service + fixed;
  const result = net - expenses;
  // Conservative sufficient bound with individually rounded deductions.
  const unitNet = price - ceil(price * refundRate, 10_000n);
  const contribution =
    unitNet - ceil(price * feeRate, 10_000n) - ceil(unitNet * taxRate, 10_000n) - paidCost;
  const overhead = fixed + free * freeCost;
  const breakEven = contribution > 0n ? ceil(overhead, contribution) : null;
  return {
    currency: "RUB" as const,
    basis: "hypothetical_monthly_scenario" as const,
    gross_minor: asNumber(gross),
    refunds_minor: asNumber(refunds),
    net_receipts_minor: asNumber(net),
    payment_fees_minor: asNumber(fees),
    modeled_turnover_tax_minor: asNumber(tax),
    service_cost_minor: asNumber(service),
    fixed_cost_minor: asNumber(fixed),
    total_cost_minor: asNumber(expenses),
    modeled_result_minor: asNumber(result),
    contribution_minor: asNumber(contribution),
    conservative_break_even_users: breakEven === null ? null : asNumber(breakEven),
    result_margin_bps: net === 0n ? null : asNumber((result * 10_000n) / net)
  };
}

/** Explicit sensitivity input. Increases only per-user service costs, never
 * changes the base assumptions or treats a scenario as actual profit. */
export function simulateServiceCostStress(input: EconomicsInput, increaseBps: number) {
  const increase = integer(increaseBps, 100_000);
  const base = simulateEconomics(input);
  const stressed = calculateScenario(input, increase);
  return {
    increase_bps: increaseBps,
    base,
    stressed,
    result_delta_minor: asNumber(
      BigInt(stressed.modeled_result_minor) - BigInt(base.modeled_result_minor)
    )
  };
}
