import { quoteSpend, type SpendMeter, type SpendPolicy } from "./spend-policy.js";

/** An explicitly supplied workload, not an observed invoice or a tariff.
 * One row represents identical independent calls; media units count operations.
 * Model units per call use the conservative admission estimate, not actual tokens.
 */
export type SpendScenarioRow = {
  provider: string;
  model: string;
  meter: SpendMeter;
  units_per_call: number;
  calls: number;
};

const safe = (value: bigint): number => {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("SCENARIO_OVERFLOW");
  return Number(value);
};

/** Offline calculation only. Unknown/expired prices are never silently zero.
 * Sum per-call rounded quotes, exactly as the admission ledger would. */
export function estimateSpendScenario(
  policy: SpendPolicy,
  workload: readonly SpendScenarioRow[],
  at: number
) {
  if (!Number.isFinite(at) || workload.length > 128) throw Error("INVALID_SPEND_SCENARIO");
  let known = 0n;
  let unknownCalls = 0n;
  let totalCalls = 0n;
  const rows = workload.map((row) => {
    if (
      !Number.isSafeInteger(row.calls) ||
      row.calls < 1 ||
      row.calls > 1_000_000 ||
      !Number.isSafeInteger(row.units_per_call) ||
      row.units_per_call < 1 ||
      row.units_per_call > 2_000_000_000 ||
      !row.provider ||
      !row.model
    )
      throw Error("INVALID_SPEND_SCENARIO");
    totalCalls += BigInt(row.calls);
    try {
      const quote = quoteSpend(policy, { ...row, units: row.units_per_call }, at);
      const total = BigInt(quote.ceiling_micros) * BigInt(row.calls);
      known += total;
      return {
        ...row,
        status: "priced" as const,
        quote_per_call_micros: quote.ceiling_micros,
        total_micros: safe(total)
      };
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "SPEND_PRICE_UNKNOWN_OR_EXPIRED")
        throw error;
      unknownCalls += BigInt(row.calls);
      return {
        ...row,
        status: "unknown" as const,
        quote_per_call_micros: null,
        total_micros: null
      };
    }
  });
  return {
    currency: policy.currency,
    basis: "hypothetical_prospective_admission" as const,
    invoice_reconciled: false as const,
    calls: safe(totalCalls),
    unknown_calls: safe(unknownCalls),
    known_subtotal_micros: safe(known),
    total_micros: unknownCalls > 0n ? null : safe(known),
    rows
  };
}
