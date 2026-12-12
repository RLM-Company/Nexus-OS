import { expect, it } from "vitest";
import { openDatabase, runMigrations } from "@cosmora/db";
import { AccountStore } from "../src/account-settings/account-store.js";
import { auditAdmissionReceipts } from "../src/account-settings/admission-audit.js";
import { parseSpendPolicy } from "../src/account-settings/spend-policy.js";
import { parseEntitlementPolicy } from "../src/account-settings/entitlements.js";

it("audits shared admission receipts without charging, disclosing other owners or inventing invoices", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const spend = parseSpendPolicy(
      JSON.stringify({
        currency: "RUB",
        global_limit_micros: 10000,
        owner_limit_micros: 1000,
        run_limit_micros: 100,
        rates: [
          {
            provider: "mock",
            model: "m",
            meter: "model_tokens",
            rate_micros: 0,
            verified_at: "2020-01-01T00:00:00Z",
            valid_until: "2099-01-01T00:00:00Z",
            reference: "fixture"
          }
        ]
      })
    );
    const plan = parseEntitlementPolicy(
      JSON.stringify({
        default_plan: "fixture",
        plans: [
          {
            code: "fixture",
            version: 1,
            limits: [{ meter: "model_tokens", daily: 100, monthly: 100 }]
          }
        ]
      })
    );
    const both = new AccountStore(db.sqlite, null, spend, plan);
    const spendOnly = new AccountStore(db.sqlite, null, spend);
    const planOnly = new AccountStore(db.sqlite, null, null, plan);
    both.reserve("a", "r1", 0, 10, "main", "p", "mock", "m");
    both.reserve("b", "r2", 0, 10, "main", "p", "mock", "m");
    spendOnly.reserve("a", "r3", 0, 10, "main", "p", "mock", "m");
    planOnly.reserve("a", "r4", 0, 10, "main", "p", "mock", "m");
    const result = auditAdmissionReceipts(db.sqlite, "a");
    expect(result).toMatchObject({
      spend_receipts: 2,
      entitlement_receipts: 2,
      paired_receipts: 1,
      spend_without_pair: 1,
      entitlement_without_pair: 1,
      inconsistent_pairs: 0,
      provider_invoice_reconciled: false
    });
    expect(auditAdmissionReceipts(db.sqlite, "b")).toMatchObject({
      spend_receipts: 1,
      entitlement_receipts: 1,
      paired_receipts: 1
    });
    db.sqlite
      .prepare("UPDATE kosmora_spend_admissions SET units=11 WHERE run_id='r1'")
      .run();
    expect(auditAdmissionReceipts(db.sqlite, "a").inconsistent_pairs).toBe(1);
    expect(auditAdmissionReceipts(db.sqlite, "b").inconsistent_pairs).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_usage_holds").get()?.n).toBe(4);
  } finally {
    db.close();
  }
});
