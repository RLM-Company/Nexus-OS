import type { DatabaseSync } from "node:sqlite";
import { PayConflictError } from "@cosmora/db";
import {
  grantPlanTermInTransaction,
  grantTokenCreditsInTransaction,
  parseEntitlementPolicy,
  type EntitlementPolicy
} from "./account-settings/entitlements.js";

type Plan = EntitlementPolicy["plans"][number];
type Offer = { code: string; amount_minor: number } & (
  { kind: "tokens"; units: number } | { kind: "term"; days: number; plan: Plan }
);
const invalid = () => new PayConflictError("INVALID_FULFILLMENT_OFFER");
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
};
const integer = (value: unknown, min: number, max: number): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw invalid();
  return value;
};
const code = (value: unknown): string => {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/u.test(value)) throw invalid();
  return value;
};
function checkedOffer(value: unknown): Offer {
  const x = record(value);
  const base = { code: code(x.code), amount_minor: integer(x.amount_minor, 100, 100000000) };
  if (x.kind === "tokens" && Object.keys(x).length === 4)
    return { ...base, kind: "tokens", units: integer(x.units, 1, 2000000000) };
  if (x.kind === "term" && Object.keys(x).length === 5) {
    const planCode = code(record(x.plan).code);
    const policy = parseEntitlementPolicy(
      JSON.stringify({ default_plan: planCode, plans: [x.plan] })
    );
    if (!policy) throw invalid();
    return { ...base, kind: "term", days: integer(x.days, 1, 366), plan: policy.plans[0]! };
  }
  throw invalid();
}

/** Operator inputs only. No configured offer activates a payment gateway. */
export function parsePayOffers(
  raw: string | undefined,
  policy: EntitlementPolicy | null
): Offer[] | null {
  if (raw === undefined) return null;
  if (!policy || !raw || raw.length > 64000) throw invalid();
  const values: unknown = JSON.parse(raw);
  if (!Array.isArray(values) || !values.length || values.length > 32) throw invalid();
  const offers = values.map((value: unknown) => {
    const x = record(value);
    if (x.kind === "term") {
      const plan = policy.plans.find((item) => item.code === x.plan);
      if (!plan) throw invalid();
      return checkedOffer({ ...x, plan });
    }
    return checkedOffer(x);
  });
  if (new Set(offers.map((offer) => offer.code)).size !== offers.length) throw invalid();
  return offers;
}

export class PayFulfillment {
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly offers: readonly Offer[]
  ) {}

  snapshot(code: string, amount: number): string | undefined {
    const offer = this.offers.find((item) => item.code === code && item.amount_minor === amount);
    return offer ? JSON.stringify(offer) : undefined;
  }

  status(owner: string, id: string) {
    if (
      this.sqlite
        .prepare("SELECT 1 FROM kosmora_pay_fulfillments WHERE order_id=? AND owner_id=?")
        .get(id, owner)
    )
      return "fulfilled";
    return this.sqlite
      .prepare("SELECT 1 FROM kosmora_pay_offers WHERE order_id=? AND owner_id=?")
      .get(id, owner)
      ? "awaiting_fulfillment"
      : "no_frozen_offer";
  }

  subscription(owner: string, now = new Date().toISOString()) {
    const terms = this.sqlite
      .prepare(
        "SELECT plan_code,plan_version,starts_at,ends_at FROM kosmora_entitlement_terms WHERE owner_id=? AND ends_at>? ORDER BY starts_at LIMIT 100"
      )
      .all(owner, now);
    return {
      renewal_mode: "manual",
      automatic_renewal: false,
      cancellation_required: false,
      terms
    };
  }

  /** Local fulfillment only after server-verified payment is committed.
   * Payment evidence survives failure; a repeated verified read can retry fulfillment.
   * The grant and receipt share one SQLite write transaction. */
  settle(owner: string, id: string): void {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const row = this.sqlite
        .prepare(
          "SELECT p.*,o.snapshot_json FROM pay_orders p JOIN kosmora_pay_offers o ON o.order_id=p.id AND o.owner_id=p.owner_id WHERE p.id=? AND p.owner_id=?"
        )
        .get(id, owner);
      if (!row) {
        this.sqlite.exec("COMMIT");
        return;
      }
      if (
        row.status !== "succeeded" ||
        row.currency !== "RUB" ||
        !row.provider_payment_id ||
        !this.sqlite
          .prepare(
            "SELECT 1 FROM pay_order_events WHERE order_id=? AND owner_id=? AND status='succeeded' AND source='provider.verified_read'"
          )
          .get(id, owner)
      )
        throw new PayConflictError("PAYMENT_NOT_VERIFIED");
      if (this.status(owner, id) === "fulfilled") {
        this.sqlite.exec("COMMIT");
        return;
      }
      if (
        this.sqlite.prepare("SELECT 1 FROM kosmora_verified_refunds WHERE order_id=?").get(id)
      )
        throw new PayConflictError("REFUNDED_PAYMENT_REQUIRES_MANUAL_REVIEW");
      const offer = checkedOffer(JSON.parse(String(row.snapshot_json)));
      if (offer.code !== row.plan_code || offer.amount_minor !== row.amount_minor) throw invalid();
      const source = "pay:" + id;
      if (offer.kind === "tokens")
        grantTokenCreditsInTransaction(this.sqlite, owner, source, offer.units);
      else {
        const last = this.sqlite
          .prepare("SELECT MAX(ends_at) end FROM kosmora_entitlement_terms WHERE owner_id=?")
          .get(owner)?.end;
        const paid = Date.parse(String(row.updated_at));
        const latest = last === null || last === undefined ? paid : Date.parse(String(last));
        if (!Number.isFinite(paid) || !Number.isFinite(latest)) throw invalid();
        const start = Math.max(paid, latest);
        grantPlanTermInTransaction(
          this.sqlite,
          { default_plan: offer.plan.code, plans: [offer.plan] },
          {
            owner,
            source,
            plan: offer.plan.code,
            startsAt: new Date(start).toISOString(),
            endsAt: new Date(start + offer.days * 86400000).toISOString()
          }
        );
      }
      this.sqlite
        .prepare(
          "INSERT INTO kosmora_pay_fulfillments(order_id,owner_id,kind,source_ref,created_at) VALUES(?,?,?,?,?)"
        )
        .run(id, owner, offer.kind, source, new Date().toISOString());
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      if (error instanceof PayConflictError) throw error;
      throw new PayConflictError("PAYMENT_VERIFIED_FULFILLMENT_PENDING");
    }
  }
}
