import type { DatabaseSync } from "node:sqlite";

export type SpendMeter =
  | "model_tokens"
  | "media:image"
  | "media:speech"
  | "media:transcription"
  | "media:sfx"
  | "media:music"
  | "media:video";
type Rate = {
  provider: string;
  model: string;
  meter: SpendMeter;
  rate_micros: number;
  verified_at: string;
  valid_until: string;
  reference: string;
};
export type SpendPolicy = Readonly<{
  currency: "USD" | "RUB";
  global_limit_micros: number;
  owner_limit_micros: number;
  run_limit_micros: number;
  rates: readonly Rate[];
}>;
const meters = new Set<string>([
  "model_tokens",
  "media:image",
  "media:speech",
  "media:transcription",
  "media:sfx",
  "media:music",
  "media:video"
]);
const invalid = () => Error("INVALID_SPEND_POLICY");
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
};
const keys = (value: Record<string, unknown>, expected: string[]) => {
  if (
    Object.keys(value).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(value, key))
  )
    throw invalid();
};
const integer = (value: unknown, min: number): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > 1e12)
    throw invalid();
  return value;
};
const string = (value: unknown, max: number): string => {
  if (typeof value !== "string" || !value.trim() || value.length > max || value !== value.trim())
    throw invalid();
  return value;
};

/** Operator-reviewed maximum rates, not live invoices or automatically fetched prices.
 * Model token rates are micros per million tokens, using the higher input/output rate.
 * Media rates are maximum micros for one operation within its existing media limits. */
export function parseSpendPolicy(raw: string | undefined): SpendPolicy | null {
  if (raw === undefined) return null;
  if (!raw || raw.length > 64_000) throw invalid();
  const value = record(JSON.parse(raw));
  keys(value, [
    "currency",
    "global_limit_micros",
    "owner_limit_micros",
    "run_limit_micros",
    "rates"
  ]);
  if (value.currency !== "USD" && value.currency !== "RUB") throw invalid();
  const global = integer(value.global_limit_micros, 1);
  const owner = integer(value.owner_limit_micros, 1);
  const run = integer(value.run_limit_micros, 1);
  if (run > owner || owner > global || !Array.isArray(value.rates) || value.rates.length > 128)
    throw invalid();
  const seen = new Set<string>();
  const rates: Rate[] = value.rates.map((item: unknown) => {
    const row = record(item);
    keys(row, [
      "provider",
      "model",
      "meter",
      "rate_micros",
      "verified_at",
      "valid_until",
      "reference"
    ]);
    const provider = string(row.provider, 128);
    const model = string(row.model, 200);
    const meter = string(row.meter, 32);
    if (!meters.has(meter)) throw invalid();
    const rate = integer(row.rate_micros, provider === "mock" ? 0 : 1);
    const verified = string(row.verified_at, 32);
    const until = string(row.valid_until, 32);
    if (
      !Number.isFinite(Date.parse(verified)) ||
      !Number.isFinite(Date.parse(until)) ||
      Date.parse(verified) >= Date.parse(until)
    )
      throw invalid();
    const key = JSON.stringify([provider, model, meter]);
    if (seen.has(key)) throw invalid();
    seen.add(key);
    return {
      provider,
      model,
      meter: meter as SpendMeter,
      rate_micros: rate,
      verified_at: verified,
      valid_until: until,
      reference: string(row.reference, 256)
    };
  });
  return {
    currency: value.currency,
    global_limit_micros: global,
    owner_limit_micros: owner,
    run_limit_micros: run,
    rates
  };
}

type Admission = {
  id: string;
  owner: string;
  runId: string;
  attempt: number;
  stage: "main" | "to_en" | "from_en";
  provider: string;
  model: string;
  meter: SpendMeter;
  units: number;
};
const activeRate = (rate: Rate, time: number) =>
  Date.parse(rate.verified_at) <= time && time < Date.parse(rate.valid_until);
const sum = (row: unknown): number => {
  const value = (row as { total: number }).total;
  if (!Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
};

/** Pure quote shared by admission and offline scenario calculations. Never
 * creates a reservation, bills a customer or converts currencies. */
export function quoteSpend(
  policy: SpendPolicy,
  input: Pick<Admission, "provider" | "model" | "meter" | "units">,
  time: number
): { ceiling_micros: number; rate: Rate } {
  if (!Number.isSafeInteger(input.units) || input.units < 1 || !Number.isFinite(time))
    throw invalid();
  const rate = policy.rates.find(
    (item) =>
      item.provider === input.provider && item.model === input.model && item.meter === input.meter
  );
  if (!rate || !activeRate(rate, time)) throw Error("SPEND_PRICE_UNKNOWN_OR_EXPIRED");
  const numerator = BigInt(rate.rate_micros) * BigInt(input.units);
  const divisor = input.meter === "model_tokens" ? 1_000_000n : 1n;
  const quote = Number((numerator + divisor - 1n) / divisor);
  if (!Number.isSafeInteger(quote)) throw invalid();
  return { ceiling_micros: quote, rate };
}

function calculateSpend(
  sqlite: DatabaseSync,
  policy: SpendPolicy,
  input: Pick<Admission, "owner" | "runId" | "provider" | "model" | "meter" | "units">,
  time: number
) {
  const { ceiling_micros: quote, rate } = quoteSpend(policy, input, time);
  if (
    sqlite
      .prepare("SELECT 1 FROM kosmora_spend_admissions WHERE currency<>? LIMIT 1")
      .get(policy.currency)
  )
    throw Error("SPEND_CURRENCY_CHANGED");
  const global = sum(
    sqlite
      .prepare("SELECT COALESCE(SUM(ceiling_micros),0) total FROM kosmora_spend_admissions")
      .get()
  );
  const owner = sum(
    sqlite
      .prepare(
        "SELECT COALESCE(SUM(ceiling_micros),0) total FROM kosmora_spend_admissions WHERE owner_id=?"
      )
      .get(input.owner)
  );
  const run = sum(
    sqlite
      .prepare(
        "SELECT COALESCE(SUM(ceiling_micros),0) total FROM kosmora_spend_admissions WHERE owner_id=? AND run_id=?"
      )
      .get(input.owner, input.runId)
  );
  if (
    quote > policy.global_limit_micros - global ||
    quote > policy.owner_limit_micros - owner ||
    quote > policy.run_limit_micros - run
  )
    throw Error("SPEND_LIMIT_EXCEEDED");
  return { quote, rate };
}

/** Internal observation only. The real admission rechecks all ceilings. */
export function previewSpend(
  sqlite: DatabaseSync,
  policy: SpendPolicy,
  input: Pick<Admission, "owner" | "runId" | "provider" | "model" | "meter" | "units">,
  time = Date.now()
) {
  sqlite.exec("SAVEPOINT spend_preview");
  try {
    const { quote } = calculateSpend(sqlite, policy, input, time);
    sqlite.exec("RELEASE spend_preview");
    return { currency: policy.currency, ceiling_micros: quote, reserved: false as const };
  } catch (error) {
    sqlite.exec("ROLLBACK TO spend_preview; RELEASE spend_preview");
    throw error;
  }
}

/** Called only inside the same BEGIN IMMEDIATE transaction as token admission.
 * The prospective ceiling intentionally never frees a quote automatically, even on cancellation.
 * This is a conservative admission counter, not a second actual-usage ledger. */
export function admitSpend(sqlite: DatabaseSync, policy: SpendPolicy, input: Admission): void {
  const time = Date.now();
  const { quote, rate } = calculateSpend(sqlite, policy, input, time);
  sqlite
    .prepare(
      "INSERT INTO kosmora_spend_admissions(id,owner_id,run_id,attempt,stage,provider_id,model_id,meter,units,currency,ceiling_micros,rate_micros,rate_reference,price_verified_at,price_valid_until,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    )
    .run(
      input.id,
      input.owner,
      input.runId,
      input.attempt,
      input.stage,
      input.provider,
      input.model,
      input.meter,
      input.units,
      policy.currency,
      quote,
      rate.rate_micros,
      rate.reference,
      rate.verified_at,
      rate.valid_until,
      new Date(time).toISOString()
    );
}

export function spendStatus(sqlite: DatabaseSync, owner: string, policy: SpendPolicy | null) {
  if (!policy) return { enabled: false, actual_invoice_reconciled: false };
  // A currency change is already denied by admission. Do not report a
  // misleading fresh allowance when historical receipts use another currency.
  const currencyConflict = Boolean(
    sqlite
      .prepare("SELECT 1 FROM kosmora_spend_admissions WHERE currency<>? LIMIT 1")
      .get(policy.currency)
  );
  const counted = sum(
    sqlite
      .prepare(
        "SELECT COALESCE(SUM(ceiling_micros),0) total FROM kosmora_spend_admissions WHERE owner_id=? AND currency=?"
      )
      .get(owner, policy.currency)
  );
  return {
    enabled: true,
    currency: policy.currency,
    owner_limit_micros: policy.owner_limit_micros,
    run_limit_micros: policy.run_limit_micros,
    owner_admitted_micros: counted,
    currency_conflict: currencyConflict,
    owner_remaining_micros: currencyConflict ? 0 : Math.max(0, policy.owner_limit_micros - counted),
    configured_rates: policy.rates.length,
    current_rates: policy.rates.filter((rate) => activeRate(rate, Date.now())).length,
    basis: "prospective_admission_only",
    actual_invoice_reconciled: false
  };
}
