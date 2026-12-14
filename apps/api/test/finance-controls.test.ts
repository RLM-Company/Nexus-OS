import { afterEach, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { IdentityStore, openDatabase, PayStore, runMigrations } from "@cosmora/db";
import type { IdentityContext } from "@cosmora/contracts";
import { PayFulfillment, parsePayOffers } from "../src/pay-fulfillment.js";
import { parseEntitlementPolicy, entitlementStatus } from "../src/account-settings/entitlements.js";
import { registerFinanceControlRoutes, parseFinanceAdmins } from "../src/finance-control-routes.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";

const dbs: ReturnType<typeof openDatabase>[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});
const fixture = async () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const policy = parseEntitlementPolicy(
    JSON.stringify({
      default_plan: "base",
      plans: [
        {
          code: "base",
          version: 1,
          limits: [{ meter: "model_tokens", daily: 100, monthly: 1000 }]
        },
        { code: "pro", version: 1, limits: [{ meter: "model_tokens", daily: 200, monthly: 2000 }] }
      ]
    })
  )!;
  const offers = parsePayOffers(
    JSON.stringify([
      { code: "pack", amount_minor: 100, kind: "tokens", units: 500 },
      { code: "month", amount_minor: 99000, kind: "term", days: 30, plan: "pro" }
    ]),
    policy
  )!;
  return { db, policy, offers, store: new PayStore(db.sqlite) };
};

it("fulfills only verified paid orders using frozen terms, exactly once", async () => {
  const { db, policy, offers, store } = await fixture();
  const fulfillment = new PayFulfillment(db.sqlite, offers);
  const first = store.createOrder({
    ownerId: "a",
    customerRef: "arbitrary-customer",
    planCode: "pack",
    amountMinor: 100,
    idempotencyKey: "fixture-order-key",
    fulfillmentSnapshot: fulfillment.snapshot("pack", 100)!
  });
  store.claimDispatch("a", first.id);
  store.attachProviderPayment("a", first.id, "bank-1", "https://bank.example/order");
  expect(() => fulfillment.settle("a", first.id)).toThrow("PAYMENT_NOT_VERIFIED");
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({ credits: { available: 0 } });
  store.applyVerifiedStatus("a", first.id, {
    id: "bank-1",
    status: "succeeded",
    paid: true,
    amountMinor: 100,
    currency: "RUB"
  });
  const changed = new PayFulfillment(db.sqlite, [
    { code: "pack", amount_minor: 100, kind: "tokens", units: 999 }
  ]);
  changed.settle("b", first.id);
  changed.settle("a", first.id);
  changed.settle("a", first.id);
  expect(changed.status("a", first.id)).toBe("fulfilled");
  expect(changed.status("b", first.id)).toBe("no_frozen_offer");
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({ credits: { available: 500 } });
  expect(entitlementStatus(db.sqlite, "b", policy)).toMatchObject({ credits: { available: 0 } });
  expect(() => db.sqlite.prepare("UPDATE kosmora_pay_offers SET snapshot_json='{}'").run()).toThrow(
    "immutable"
  );
});

it("grants a frozen plan term and does not infer a grant for old paid orders", async () => {
  const { db, policy, offers, store } = await fixture();
  const fulfillment = new PayFulfillment(db.sqlite, offers);
  const order = store.createOrder({
    ownerId: "a",
    customerRef: "a",
    planCode: "month",
    amountMinor: 99000,
    idempotencyKey: "fixture-term-order",
    fulfillmentSnapshot: fulfillment.snapshot("month", 99000)!
  });
  store.claimDispatch("a", order.id);
  store.attachProviderPayment("a", order.id, "bank-2", "https://bank.example/term");
  store.applyVerifiedStatus("a", order.id, {
    id: "bank-2",
    status: "succeeded",
    paid: true,
    amountMinor: 99000,
    currency: "RUB"
  });
  fulfillment.settle("a", order.id);
  fulfillment.settle("a", order.id);
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({
    plan_code: "pro",
    plan_version: 1
  });
  const old = store.createOrder({
    ownerId: "a",
    customerRef: "a",
    planCode: "month",
    amountMinor: 99000,
    idempotencyKey: "fixture-legacy-order"
  });
  store.claimDispatch("a", old.id);
  store.attachProviderPayment("a", old.id, "bank-3", "https://bank.example/legacy");
  store.applyVerifiedStatus("a", old.id, {
    id: "bank-3",
    status: "succeeded",
    paid: true,
    amountMinor: 99000,
    currency: "RUB"
  });
  fulfillment.settle("a", old.id);
  expect(fulfillment.status("a", old.id)).toBe("no_frozen_offer");
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_entitlement_terms").get()?.n).toBe(1);
});

it("requires two configured real owner identities and independent MFA approval; never executes a payment", async () => {
  const { db } = await fixture();
  const app = Fastify();
  apps.push(app);
  const identities = new IdentityStore(db.sqlite);
  const issue = (owner: string, assurance: "single_factor" | "multi_factor") => {
    identities.registerActor(owner, owner, "owner");
    return identities.resolveSession(
      identities.issueSession({ ownerId: owner, actorId: owner, assurance, ttlMs: 60000 }).token
    )!;
  };
  let identity: IdentityContext = { ...LOCAL_DEVELOPMENT_IDENTITY, owner_id: "a", actor_id: "a" };
  const path = "/api/v1/finance-admin";
  const admins = parseFinanceAdmins(JSON.stringify(["a", "b"]));
  expect(() => parseFinanceAdmins(JSON.stringify(["a", "a"]))).toThrow();
  registerFinanceControlRoutes(app, {
    sqlite: db.sqlite,
    admins,
    identityStore: identities,
    identityFor: () => identity,
    origin: "https://kosmora.example"
  });
  expect((await app.inject(path + "/summary")).statusCode).toBe(403);
  identity = issue("a", "single_factor");
  expect((await app.inject(path + "/summary")).json()).toMatchObject({
    confirmed_gross_minor: { total: 0, orders: 0 },
    actual_profit: null,
    receipt_diagnostics: {
      spend_receipts: 0,
      entitlement_receipts: 0,
      inconsistent_pairs: 0,
      media_without_exact_quote: 0
    },
    bank_balance: null,
    execution_enabled: false
  });
  const headers = { origin: "https://kosmora.example", "x-kosmora-finance-consent": "explicit" };
  const create = () =>
    app.inject({
      method: "POST",
      url: path + "/proposals",
      headers,
      payload: { kind: "payout_review", amount_minor: 1000, reason: "fixture review" }
    });
  expect((await create()).statusCode).toBe(403);
  identity = { ...identity, assurance: "multi_factor" };
  expect((await create()).statusCode).toBe(403);
  identity = issue("a", "multi_factor");
  const created = (await create()).json<{ id: string; accepted: boolean }>();
  expect(created.accepted).toBe(true);
  const approve = () =>
    app.inject({ method: "POST", url: path + "/proposals/" + created.id + "/approve", headers });
  expect((await approve()).json()).toMatchObject({ accepted: false });
  identity = { ...identity, owner_id: "outside", actor_id: "outside" };
  expect((await approve()).statusCode).toBe(403);
  identity = issue("b", "multi_factor");
  expect((await approve()).json()).toMatchObject({ accepted: true, executed: false });
  expect((await approve()).json()).toMatchObject({ accepted: true, executed: false });
  expect((await app.inject(path + "/proposals")).json()).toMatchObject({
    items: [{ id: created.id, approvals: 1, state: "approved_for_manual_review", executed: false }]
  });
  db.sqlite
    .prepare(
      `INSERT INTO kosmora_owner_data_lifecycle
      (owner_id,state,epoch,operation_id,started_at,updated_at)
      VALUES (?,'quiescing',1,'finance-fence',datetime('now'),datetime('now'))`
    )
    .run("a");
  expect((await approve()).json()).toMatchObject({ accepted: false });
  expect((await app.inject(path + "/proposals")).json()).toMatchObject({
    items: [{ id: created.id, state: "administrator_changed", executed: false }]
  });
  db.sqlite
    .prepare("UPDATE identity_sessions SET status='revoked' WHERE session_id=?")
    .run(identity.session_id);
  expect((await create()).statusCode).toBe(403);
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM pay_orders").get()?.n).toBe(0);
  expect(() => db.sqlite.prepare("DELETE FROM kosmora_finance_approvals").run()).toThrow(
    "immutable"
  );
});

it("does not grant an unfulfilled purchase after verified refund evidence", async () => {
  const { db, offers, store } = await fixture();
  const fulfillment = new PayFulfillment(db.sqlite, offers);
  const order = store.createOrder({
    ownerId: "a",
    customerRef: "a",
    planCode: "pack",
    amountMinor: 100,
    idempotencyKey: "refund-fixture-key",
    fulfillmentSnapshot: fulfillment.snapshot("pack", 100)!
  });
  store.claimDispatch("a", order.id);
  store.attachProviderPayment("a", order.id, "bank-refund", "https://bank.example/order");
  store.applyVerifiedStatus("a", order.id, {
    id: "bank-refund",
    status: "succeeded",
    paid: true,
    amountMinor: 100,
    currency: "RUB"
  });
  store.recordVerifiedRefund("a", order.id, {
    id: "refund-fixture",
    paymentId: "bank-refund",
    status: "succeeded",
    amountMinor: 100,
    currency: "RUB"
  });
  expect(() => fulfillment.settle("a", order.id)).toThrow(
    "REFUNDED_PAYMENT_REQUIRES_MANUAL_REVIEW"
  );
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_token_credit_grants").get()?.n).toBe(0);
  expect(store.reconciliation("a")).toMatchObject({ unfulfilled_paid: 1 });
});

it("queues manual renewals without overlapping or recurring charges", async () => {
  const { db, offers, store } = await fixture();
  const fulfillment = new PayFulfillment(db.sqlite, offers);
  for (const suffix of ["first", "second"]) {
    const order = store.createOrder({
      ownerId: "a",
      customerRef: "a",
      planCode: "month",
      amountMinor: 99000,
      idempotencyKey: "renewal-fixture-" + suffix,
      fulfillmentSnapshot: fulfillment.snapshot("month", 99000)!
    });
    store.claimDispatch("a", order.id);
    store.attachProviderPayment("a", order.id, "bank-" + suffix, "https://bank.example/order");
    store.applyVerifiedStatus("a", order.id, {
      id: "bank-" + suffix,
      status: "succeeded",
      paid: true,
      amountMinor: 99000,
      currency: "RUB"
    });
    fulfillment.settle("a", order.id);
    fulfillment.settle("a", order.id);
  }
  const value = fulfillment.subscription("a");
  expect(value).toMatchObject({ renewal_mode: "manual", automatic_renewal: false });
  expect(value.terms).toHaveLength(2);
  expect(value.terms[0]?.ends_at).toBe(value.terms[1]?.starts_at);
  expect(fulfillment.subscription("b").terms).toEqual([]);
});
