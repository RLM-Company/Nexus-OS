import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadServerConfig } from "@cosmora/config";
import type { PayOrder } from "@cosmora/db";
import { openDatabase, PayConflictError, PayStore, runMigrations } from "@cosmora/db";
import { buildApp } from "../src/app.js";
import type { PayGateway, ProviderPayment, ProviderRefund } from "../src/pay-gateway.js";
import { payRelaySignature } from "../src/pay-routes.js";

class FakeBank implements PayGateway {
  createCalls = 0;
  readCalls = 0;
  status: ProviderPayment["status"] = "pending";
  paid = false;
  wrongAmount = false;
  orderId: string | undefined;
  refund: ProviderRefund | undefined;

  createPayment(input: { orderId: string; amountMinor: number }): Promise<ProviderPayment> {
    this.createCalls += 1;
    this.orderId = input.orderId;
    return Promise.resolve({
      id: `bank-${input.orderId}`,
      status: "pending",
      paid: false,
      amountMinor: input.amountMinor,
      currency: "RUB",
      confirmationUrl: `https://bank.example/checkout/${input.orderId}`
    });
  }

  getPayment(id: string): Promise<ProviderPayment> {
    this.readCalls += 1;
    return Promise.resolve({
      id,
      status: this.status,
      paid: this.paid,
      amountMinor: this.wrongAmount ? 12300 : 99000,
      currency: "RUB",
      ...(this.orderId ? { orderId: this.orderId } : {})
    });
  }

  getRefund(): Promise<ProviderRefund> {
    if (!this.refund) return Promise.reject(Error("Missing fixture refund"));
    return Promise.resolve(this.refund);
  }
}

describe("Kosmora Pay MVP: owner-only billing with verified receipts", () => {
  const config = loadServerConfig({ NODE_ENV: "test" });
  let database: ReturnType<typeof openDatabase>;
  let store: PayStore;
  let bank: FakeBank;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    database = openDatabase(":memory:");
    await runMigrations(database);
    store = new PayStore(database.sqlite);
    bank = new FakeBank();
    app = buildApp({
      config,
      database,
      payStore: store,
      payGateway: bank,
      payRelayKey: "a".repeat(64),
      payPlans: { pro: 99000 }
    });
  });

  afterEach(async () => {
    await app.close();
    database.close();
  });

  const orderHeaders = { "idempotency-key": "unique-order-key-1234" };
  const payload = { customer_ref: "internal-customer-123", plan_code: "pro" };

  const checkout = async () =>
    app.inject({
      method: "POST",
      url: "/api/v1/pay/checkout",
      headers: orderHeaders,
      payload
    });

  it("uses bank checkout, preserves idempotency and records no speculative revenue", async () => {
    const first = await checkout();
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json<PayOrder>()).toMatchObject({
      owner_id: "local-owner",
      customer_ref: "internal-customer-123",
      plan_code: "pro",
      amount_minor: 99000,
      status: "pending"
    });
    expect(first.json<PayOrder>().confirmation_url).toMatch(/^https:\/\/bank\.example\/checkout/);
    const repeated = await checkout();
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json<PayOrder>().id).toBe(first.json<PayOrder>().id);
    expect(bank.createCalls).toBe(1);

    const summary = await app.inject({ method: "GET", url: "/api/v1/pay/summary" });
    expect(summary.json<PayOrder>()).toMatchObject({
      orders_total: 1,
      awaiting_payment: 1,
      succeeded_count: 0,
      succeeded_gross_minor: 0
    });
  });

  it("refuses changing plan or customer under the same idempotency key", async () => {
    await checkout();
    const reuse = await app.inject({
      method: "POST",
      url: "/api/v1/pay/checkout",
      headers: orderHeaders,
      payload: { customer_ref: "another-customer", plan_code: "pro" }
    });
    expect(reuse.statusCode).toBe(409);
    expect(bank.createCalls).toBe(1);
  });

  it("confirms receipts only after reading the bank and handles repeated status checks", async () => {
    const first = await checkout();
    const id = first.json<{ id: string }>().id;
    bank.status = "succeeded";
    bank.paid = true;
    const confirmed = await app.inject({
      method: "POST",
      url: `/api/v1/pay/orders/${id}/verify`
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect(confirmed.json<PayOrder>()).toMatchObject({ status: "succeeded" });
    const repeated = await app.inject({
      method: "POST",
      url: `/api/v1/pay/orders/${id}/verify`
    });
    expect(repeated.statusCode).toBe(200);
    expect(store.summary("local-owner")).toMatchObject({
      succeeded_count: 1,
      succeeded_gross_minor: 99000,
      awaiting_payment: 0
    });
    const events = database.sqlite
      .prepare("SELECT status FROM pay_order_events WHERE order_id = ? ORDER BY rowid")
      .all(id) as unknown as Array<{ status: string }>;
    expect(events.map((event) => event.status)).toEqual(["pending", "succeeded"]);
  });

  it("fails closed on amount mismatch or paid=false, never inventing income", async () => {
    const first = await checkout();
    const id = first.json<{ id: string }>().id;
    bank.status = "succeeded";
    bank.paid = false;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/v1/pay/orders/${id}/verify`
        })
      ).statusCode
    ).toBe(409);
    bank.paid = true;
    bank.wrongAmount = true;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/v1/pay/orders/${id}/verify`
        })
      ).statusCode
    ).toBe(409);
    expect(store.summary("local-owner").succeeded_gross_minor).toBe(0);
  });

  it("isolates owner data and prevents tampering with append-only events", async () => {
    const own = await checkout();
    const id = own.json<{ id: string }>().id;
    expect(store.getOrder("another-owner", id)).toBeNull();
    expect(store.listOrders("another-owner")).toEqual([]);
    expect(store.summary("another-owner").orders_total).toBe(0);
    expect(() =>
      store.applyVerifiedStatus("another-owner", id, {
        id: `bank-${id}`,
        status: "succeeded",
        paid: true,
        amountMinor: 99000,
        currency: "RUB"
      })
    ).toThrow(PayConflictError);
    expect(() =>
      database.sqlite.prepare("DELETE FROM pay_order_events WHERE order_id = ?").run(id)
    ).toThrow(/immutable/);
  });

  it("never creates a payment when merchant gateway is absent", async () => {
    await app.close();
    app = buildApp({
      config,
      database,
      payStore: store,
      payPlans: { pro: 99000 }
    });
    const response = await checkout();
    expect(response.statusCode).toBe(503);
    expect(store.summary("local-owner").orders_total).toBe(0);
  });

  it("rejects unknown prices and missing request idempotency", async () => {
    const badPlan = await app.inject({
      method: "POST",
      url: "/api/v1/pay/checkout",
      headers: { "idempotency-key": "another-key-123456" },
      payload: { customer_ref: "customer-one", plan_code: "imaginary" }
    });
    const badKey = await app.inject({
      method: "POST",
      url: "/api/v1/pay/checkout",
      payload
    });
    expect(badPlan.statusCode).toBe(400);
    expect(badKey.statusCode).toBe(400);
    expect(bank.createCalls).toBe(0);
  });

  it("does not replay an uncertain create, including after reconstructing the HTTP app", async () => {
    const spy = vi
      .spyOn(bank, "createPayment")
      .mockRejectedValue(new Error("synthetic timeout after dispatch"));
    expect((await checkout()).statusCode).toBe(502);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await checkout()).statusCode).toBe(409);
    await app.close();
    app = buildApp({
      config,
      database,
      payStore: new PayStore(database.sqlite),
      payGateway: bank,
      payPlans: { pro: 99000 }
    });
    expect((await checkout()).statusCode).toBe(409);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(store.summary("local-owner").succeeded_gross_minor).toBe(0);
  });

  it("blocks a second checkout key while the first payment outcome is uncertain", async () => {
    const spy = vi.spyOn(bank, "createPayment").mockRejectedValue(Error("synthetic timeout"));
    expect((await checkout()).statusCode).toBe(502);
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/v1/pay/checkout",
      headers: { "idempotency-key": "different-order-key-123" },
      payload
    });
    expect(duplicate.statusCode).toBe(409);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(store.summary("local-owner").orders_total).toBe(1);
  });

  it("publishes only configured prices without enabling subscriptions", async () => {
    const response = await app.inject("/api/v1/pay/plans");
    expect(response.json()).toMatchObject({
      currency: "RUB",
      automatic_subscriptions: false,
      items: [{ plan_code: "pro", amount_minor: 99000 }]
    });
    expect(bank.createCalls).toBe(0);
  });

  it("admits only one concurrent create and joins it before closing the API", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const create = bank.createPayment.bind(bank);
    const spy = vi.spyOn(bank, "createPayment").mockImplementation(async (input) => {
      entered();
      await gate;
      return create(input);
    });
    const first = checkout();
    await started;
    expect((await checkout()).statusCode).toBe(409);
    let closed = false;
    const closing = app.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    release();
    expect((await first).statusCode).toBe(200);
    await closing;
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("refuses a fenced owner before sending any money request", async () => {
    database.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('local-owner',1,'quiescing','fixture','now','now')"
      )
      .run();
    expect((await checkout()).statusCode).toBe(409);
    expect(bank.createCalls).toBe(0);
    expect(store.summary("local-owner").orders_total).toBe(0);
  });

  it("refuses a late bank verification after the owner privacy fence changes", async () => {
    const first = await checkout();
    const id = first.json<PayOrder>().id;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    bank.status = "succeeded";
    bank.paid = true;
    const read = bank.getPayment.bind(bank);
    const spy = vi.spyOn(bank, "getPayment").mockImplementation(async (paymentId) => {
      entered();
      await gate;
      return read(paymentId);
    });
    const verifying = app.inject({ method: "POST", url: `/api/v1/pay/orders/${id}/verify` });
    await started;
    try {
      database.sqlite
        .prepare(
          "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('local-owner',1,'quiescing','fixture','now','now')"
        )
        .run();
    } finally {
      release();
    }
    const blocked = await verifying;
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(store.getOrder("local-owner", id)?.status).toBe("pending");
    expect(store.summary("local-owner").succeeded_gross_minor).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(bank.createCalls).toBe(1);

    // Reconciliation is a fresh read of the original payment, never another charge.
    database.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='active' WHERE owner_id=?")
      .run("local-owner");
    const verified = await app.inject({ method: "POST", url: `/api/v1/pay/orders/${id}/verify` });
    expect(verified.statusCode, verified.body).toBe(200);
    expect(verified.json<PayOrder>().status).toBe("succeeded");
    expect(store.summary("local-owner").succeeded_gross_minor).toBe(99000);
    expect(bank.createCalls).toBe(1);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("keeps order identity and terminal status immutable at the database boundary", async () => {
    const first = await checkout(),
      id = first.json<PayOrder>().id;
    expect(() =>
      database.sqlite.prepare("UPDATE pay_orders SET owner_id='attacker' WHERE id=?").run(id)
    ).toThrow("immutable");
    expect(() =>
      database.sqlite.prepare("UPDATE pay_orders SET amount_minor=100 WHERE id=?").run(id)
    ).toThrow("immutable");
    expect(() =>
      database.sqlite.prepare("DELETE FROM pay_order_dispatches WHERE order_id=?").run(id)
    ).toThrow("immutable");
  });

  it("recovers an uncertain create using exact provider metadata without another charge", async () => {
    const spy = vi.spyOn(bank, "createPayment").mockRejectedValue(Error("synthetic timeout"));
    expect((await checkout()).statusCode).toBe(502);
    const order = store.listOrders("local-owner")[0]!;
    expect(store.reconciliation("local-owner")).toMatchObject({ uncertain_creates: 1 });
    const recover = () =>
      app.inject({
        method: "POST",
        url: `/api/v1/pay/orders/${order.id}/recover`,
        payload: { payment_id: "bank-recovery" }
      });
    bank.status = "succeeded";
    bank.paid = true;
    bank.orderId = "unrelated-order";
    expect((await recover()).statusCode).toBe(409);
    bank.orderId = order.id;
    bank.wrongAmount = true;
    expect((await recover()).statusCode).toBe(409);
    bank.wrongAmount = false;
    expect((await recover()).statusCode).toBe(200);
    expect((await recover()).statusCode).toBe(200);
    expect(store.getOrder("local-owner", order.id)?.status).toBe("succeeded");
    expect(store.reconciliation("local-owner")).toMatchObject({ uncertain_creates: 0 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(store.summary("local-owner").succeeded_count).toBe(1);
  });

  it("treats signed relay notifications only as a trigger for a verified read", async () => {
    const order = (await checkout()).json<PayOrder>();
    const key = "a".repeat(64);
    const body = {
      order_id: order.id,
      payment_id: order.provider_payment_id!,
      sent_at: new Date().toISOString()
    };
    const relay = (payload: typeof body, signature: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/pay/relay",
        payload,
        headers: { "x-kosmora-pay-signature": signature }
      });
    expect((await relay(body, "b".repeat(64))).statusCode).toBe(403);
    const stale = { ...body, sent_at: new Date(Date.now() - 600000).toISOString() };
    expect((await relay(stale, payRelaySignature(stale, key))).statusCode).toBe(403);
    expect(bank.readCalls).toBe(0);
    const signature = payRelaySignature(body, key);
    expect((await relay(body, signature)).statusCode).toBe(200);
    expect(store.getOrder("local-owner", order.id)?.status).toBe("pending");
    bank.status = "succeeded";
    bank.paid = true;
    expect((await relay(body, signature)).statusCode).toBe(200);
    expect((await relay(body, signature)).statusCode).toBe(200);
    expect(store.summary("local-owner").succeeded_count).toBe(1);
    expect(bank.createCalls).toBe(1);
  });

  it("records provider-verified refunds once, capped by original payment", async () => {
    const order = (await checkout()).json<PayOrder>();
    bank.status = "succeeded";
    bank.paid = true;
    const verified = await app.inject({
      method: "POST",
      url: `/api/v1/pay/orders/${order.id}/verify`
    });
    expect(verified.statusCode).toBe(200);
    const verifyRefund = (id: string) =>
      app.inject({
        method: "POST",
        url: `/api/v1/pay/orders/${order.id}/refund-verify`,
        payload: { refund_id: id }
      });
    bank.refund = {
      id: "refund-1",
      paymentId: "wrong-payment",
      status: "succeeded",
      amountMinor: 50000,
      currency: "RUB"
    };
    expect((await verifyRefund("refund-1")).statusCode).toBe(409);
    bank.refund.paymentId = order.provider_payment_id!;
    bank.refund.status = "pending";
    expect((await verifyRefund("refund-1")).statusCode).toBe(409);
    bank.refund.status = "succeeded";
    expect((await verifyRefund("refund-1")).statusCode).toBe(200);
    expect((await verifyRefund("refund-1")).statusCode).toBe(200);
    bank.refund = { ...bank.refund, id: "refund-2", amountMinor: 50000 };
    expect((await verifyRefund("refund-2")).statusCode).toBe(409);
    bank.refund.amountMinor = 49000;
    expect((await verifyRefund("refund-2")).statusCode).toBe(200);
    expect(store.reconciliation("local-owner")).toMatchObject({
      verified_refund_minor: 99000,
      complete_provider_reconciliation: false
    });
    expect(store.reconciliation("other-owner")).toMatchObject({ verified_refund_minor: 0 });
    expect(store.summary("local-owner").succeeded_gross_minor).toBe(99000);
    expect(() => database.sqlite.prepare("DELETE FROM kosmora_verified_refunds").run()).toThrow(
      "immutable"
    );
  });

  it("replays the original amount even after the catalog changes", async () => {
    const first = (await checkout()).json<PayOrder>();
    await app.close();
    app = buildApp({ config, database, payStore: store, payGateway: bank, payPlans: {} });
    const replay = await checkout();
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json<PayOrder>()).toMatchObject({ id: first.id, amount_minor: 99000 });
    expect(bank.createCalls).toBe(1);
    expect((await app.inject("/api/v1/pay/subscription")).json()).toMatchObject({
      renewal_mode: "manual",
      automatic_renewal: false,
      cancellation_required: false
    });
  });

  it("cannot bypass an unresolved order by changing the customer reference", async () => {
    expect((await checkout()).statusCode).toBe(200);
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/v1/pay/checkout",
      headers: { "idempotency-key": "second-customer-key-123" },
      payload: { ...payload, customer_ref: "different-customer" }
    });
    expect(duplicate.statusCode).toBe(409);
    expect(bank.createCalls).toBe(1);
  });

  it("cancels only undispatched local renewals and never reuses a canceled order", async () => {
    const local = store.createOrder({
      ownerId: "local-owner",
      customerRef: payload.customer_ref,
      planCode: payload.plan_code,
      amountMinor: 99000,
      idempotencyKey: orderHeaders["idempotency-key"]
    });
    const cancel = (id: string) =>
      app.inject({ method: "POST", url: `/api/v1/pay/orders/${id}/cancel-undispatched` });
    expect((await cancel(local.id)).json()).toMatchObject({ status: "canceled" });
    expect((await cancel(local.id)).statusCode).toBe(200);
    expect((await checkout()).json()).toMatchObject({ id: local.id, status: "canceled" });
    expect(bank.createCalls).toBe(0);
    const next = await app.inject({
      method: "POST",
      url: "/api/v1/pay/checkout",
      headers: { "idempotency-key": "next-renewal-key-123" },
      payload
    });
    expect(next.statusCode).toBe(200);
    expect((await cancel(next.json<PayOrder>().id)).statusCode).toBe(409);
    expect(bank.createCalls).toBe(1);
  });

  it("does not probe the provider for foreign or undispatched orders", async () => {
    const make = (ownerId: string) =>
      store.createOrder({
        ownerId,
        customerRef: "fixture",
        planCode: "pro",
        amountMinor: 99000,
        idempotencyKey: "security-fixture-key"
      });
    const foreign = make("other-owner");
    const own = make("local-owner");
    store.claimDispatch("other-owner", foreign.id);
    for (const id of [foreign.id, own.id]) {
      const result = await app.inject({
        method: "POST",
        url: `/api/v1/pay/orders/${id}/recover`,
        payload: { payment_id: "bank-security" }
      });
      expect(result.statusCode).toBe(409);
    }
    expect(bank.readCalls).toBe(0);
    expect(bank.createCalls).toBe(0);
  });

  it("does not recover an order after a privacy fence appears during a provider read", async () => {
    vi.spyOn(bank, "createPayment").mockRejectedValue(Error("synthetic timeout"));
    expect((await checkout()).statusCode).toBe(502);
    const order = store.listOrders("local-owner")[0]!;
    vi.spyOn(bank, "getPayment").mockImplementation(async (id) => {
      // Preserve an asynchronous provider boundary before the privacy fence appears.
      await Promise.resolve();
      database.sqlite
        .prepare(
          "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('local-owner',1,'quiescing','fixture','now','now')"
        )
        .run();
      return {
        id,
        orderId: order.id,
        status: "succeeded",
        paid: true,
        amountMinor: 99000,
        currency: "RUB"
      };
    });
    const response = await app.inject({
      method: "POST",
      url: `/api/v1/pay/orders/${order.id}/recover`,
      payload: { payment_id: "bank-security" }
    });
    expect(response.statusCode).toBe(409);
    expect(store.getOrder("local-owner", order.id)).toMatchObject({
      status: "created",
      provider_payment_id: null
    });
  });

  it("rejects a signed relay when the local key is absent", async () => {
    const order = (await checkout()).json<PayOrder>();
    await app.close();
    app = buildApp({ config, database, payStore: store, payGateway: bank, payPlans: {} });
    const body = {
      order_id: order.id,
      payment_id: order.provider_payment_id!,
      sent_at: new Date().toISOString()
    };
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/pay/relay",
      payload: body,
      headers: { "x-kosmora-pay-signature": payRelaySignature(body, "a".repeat(64)) }
    });
    expect(response.statusCode).toBe(403);
    expect(bank.readCalls).toBe(0);
  });
});
