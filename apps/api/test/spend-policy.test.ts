import { afterEach, expect, it } from "vitest";
import { openDatabase, runMigrations } from "@cosmora/db";
import { AccountStore, QuotaExceededError } from "../src/account-settings/account-store.js";
import { parseSpendPolicy, previewSpend } from "../src/account-settings/spend-policy.js";

const dbs: ReturnType<typeof openDatabase>[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});
const rate = {
  provider: "fixture",
  model: "model",
  meter: "model_tokens",
  rate_micros: 1_000_000,
  verified_at: "2020-01-01T00:00:00Z",
  valid_until: "2099-01-01T00:00:00Z",
  reference: "synthetic fixture only"
};
const config = {
  currency: "USD",
  global_limit_micros: 150,
  owner_limit_micros: 100,
  run_limit_micros: 70,
  rates: [rate, { ...rate, meter: "media:image", rate_micros: 50 }]
};
const fixture = async () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const policy = parseSpendPolicy(JSON.stringify(config));
  return { db, policy, account: new AccountStore(db.sqlite, null, policy) };
};

it("reserves monetary upper quotes atomically across owner, run and global scopes", async () => {
  const { db, policy, account } = await fixture();
  const id = account.reserve("a", "r1", 0, 60, "main", "p", "fixture", "model");
  expect(() => account.reserve("a", "r1", 1, 11, "main", "p", "fixture", "model")).toThrow(
    QuotaExceededError
  );
  expect(() => account.reserve("a", "r1", 0, 60, "main", "p", "fixture", "model")).toThrow(
    QuotaExceededError
  );
  expect(() => account.reserve("a", "r2", 0, 41, "main", "p", "fixture", "model")).toThrow(
    QuotaExceededError
  );
  account.uncertainReservation(id, "main");
  const reopened = new AccountStore(db.sqlite, null, policy);
  reopened.reserve("b", "r3", 0, 70, "main", "p", "fixture", "model");
  expect(() => reopened.reserve("c", "r4", 0, 21, "main", "p", "fixture", "model")).toThrow(
    QuotaExceededError
  );
  expect(reopened.quotaStatus("a").monetary_admission).toMatchObject({
    owner_admitted_micros: 60,
    owner_remaining_micros: 40
  });
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_spend_admissions").get()?.n).toBe(2);
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_usage_holds").get()?.n).toBe(2);
});

it("distinguishes a media operation from synthetic token reservations and blocks unpriced operations", async () => {
  const { account } = await fixture();
  expect(() => account.reserve("a", "unknown", 0, 10, "main", "p", "unknown", "model")).toThrow(
    QuotaExceededError
  );
  account.reserve("a", "media:1", 1, 200000, "main", "", "fixture", "model", "media:image");
  expect(account.quotaStatus("a").monetary_admission).toMatchObject({ owner_admitted_micros: 50 });
  expect(() =>
    account.reserve("a", "media:2", 1, 200000, "main", "", "fixture", "model", "media:speech")
  ).toThrow(QuotaExceededError);
});

it("rejects expired, future, duplicate or untrusted price metadata without inventing costs", async () => {
  expect(parseSpendPolicy(undefined)).toBeNull();
  expect(() => parseSpendPolicy(JSON.stringify({ ...config, rates: [rate, rate] }))).toThrow(
    "INVALID_SPEND_POLICY"
  );
  expect(() =>
    parseSpendPolicy(JSON.stringify({ ...config, rates: [{ ...rate, rate_micros: 0 }] }))
  ).toThrow("INVALID_SPEND_POLICY");
  const { db } = await fixture();
  const expired = parseSpendPolicy(
    JSON.stringify({ ...config, rates: [{ ...rate, valid_until: "2021-01-01T00:00:00Z" }] })
  );
  const account = new AccountStore(db.sqlite, null, expired);
  expect(() => account.reserve("a", "r1", 0, 1, "main", "", "fixture", "model")).toThrow(
    QuotaExceededError
  );
  expect(account.quotaStatus("a").monetary_admission).toMatchObject({ current_rates: 0 });
});

it("previews exact route costs without reserving or weakening atomic admission", async () => {
  const { db, policy, account } = await fixture();
  const input = {
    owner: "a",
    runId: "r1",
    provider: "fixture",
    model: "model",
    meter: "model_tokens" as const,
    units: 60
  };
  expect(previewSpend(db.sqlite, policy!, input)).toEqual({
    currency: "USD",
    ceiling_micros: 60,
    reserved: false
  });
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_spend_admissions").get()?.n).toBe(0);
  account.reserve("a", "r1", 0, 60, "main", "p", "fixture", "model");
  expect(() => previewSpend(db.sqlite, policy!, input)).toThrow("SPEND_LIMIT_EXCEEDED");
  expect(() => previewSpend(db.sqlite, policy!, { ...input, model: "unknown" })).toThrow(
    "SPEND_PRICE_UNKNOWN_OR_EXPIRED"
  );
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_spend_admissions").get()?.n).toBe(1);
});

it("reports no available monetary allowance after a currency change", async () => {
  const { db, policy, account } = await fixture();
  account.reserve("a", "usd-run", 0, 10, "main", "p", "fixture", "model");
  const changed = new AccountStore(db.sqlite, null, { ...policy!, currency: "RUB" });
  expect(changed.quotaStatus("a").monetary_admission).toMatchObject({
    currency: "RUB",
    currency_conflict: true,
    owner_remaining_micros: 0
  });
  expect(() => changed.reserve("a", "rub-run", 0, 1, "main", "p", "fixture", "model")).toThrow(
    QuotaExceededError
  );
});
