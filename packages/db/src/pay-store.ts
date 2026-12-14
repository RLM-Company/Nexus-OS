import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type PayOrderStatus = "created" | "pending" | "succeeded" | "canceled";

export interface PayOrder {
  id: string;
  owner_id: string;
  customer_ref: string;
  plan_code: string;
  amount_minor: number;
  currency: "RUB";
  idempotency_key: string;
  status: PayOrderStatus;
  provider_payment_id: string | null;
  confirmation_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaySummary {
  currency: "RUB";
  orders_total: number;
  awaiting_payment: number;
  succeeded_count: number;
  canceled_count: number;
  succeeded_gross_minor: number;
}

export class PayConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayConflictError";
  }
}

type PayRow = PayOrder;

type RecoveryEvidence = {
  id: string;
  orderId?: string;
  status: "pending" | "succeeded" | "canceled";
  paid: boolean;
  amountMinor: number;
  currency: string;
  confirmationUrl?: string;
};

type RefundEvidence = {
  id: string;
  paymentId: string;
  status: "pending" | "succeeded" | "canceled";
  amountMinor: number;
  currency: string;
};

const isAmount = (amount: number): boolean =>
  Number.isSafeInteger(amount) && amount >= 100 && amount <= 100_000_000;

const assertText = (value: string, max: number, name: string): void => {
  if (typeof value !== "string" || value.trim() !== value || !value || value.length > max) {
    throw new Error(`Invalid ${name}`);
  }
};

export class PayStore {
  constructor(private readonly sqlite: DatabaseSync) {}

  assertWritable(ownerId: string): void {
    if (
      this.sqlite
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(ownerId)
    )
      throw new PayConflictError("OWNER_DATA_FENCED");
  }

  /** Exactly one local admission, even across restart/connections. An uncertain create requires reconciliation, never another POST. */
  claimDispatch(ownerId: string, id: string): boolean {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.assertWritable(ownerId);
      const order = this.getOrder(ownerId, id);
      if (!order || order.status !== "created" || order.provider_payment_id)
        throw new PayConflictError("Invalid dispatch state");
      const claimed = this.sqlite
        .prepare(
          "INSERT INTO pay_order_dispatches SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM pay_order_dispatches WHERE order_id=?)"
        )
        .run(id, ownerId, new Date().toISOString(), id);
      this.sqlite.exec("COMMIT");
      return Number(claimed.changes) === 1;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  getOrder(ownerId: string, id: string): PayOrder | null {
    const row = this.sqlite
      .prepare("SELECT * FROM pay_orders WHERE owner_id = ? AND id = ?")
      .get(ownerId, id) as PayRow | undefined;
    return row ?? null;
  }

  getByIdempotency(ownerId: string, key: string): PayOrder | null {
    const row = this.sqlite
      .prepare("SELECT * FROM pay_orders WHERE owner_id = ? AND idempotency_key = ?")
      .get(ownerId, key) as PayRow | undefined;
    return row ?? null;
  }

  createOrder(input: {
    ownerId: string;
    customerRef: string;
    planCode: string;
    amountMinor: number;
    idempotencyKey: string;
    fulfillmentSnapshot?: string;
  }): PayOrder {
    assertText(input.ownerId, 256, "owner");
    assertText(input.customerRef, 128, "customer reference");
    assertText(input.planCode, 64, "plan");
    assertText(input.idempotencyKey, 64, "idempotency key");
    if (!isAmount(input.amountMinor)) throw new Error("Invalid payment amount");
    if (input.fulfillmentSnapshot !== undefined)
      assertText(input.fulfillmentSnapshot, 16000, "fulfillment snapshot");
    this.sqlite.exec("BEGIN IMMEDIATE;");
    try {
      this.assertWritable(input.ownerId);
      const existing = this.getByIdempotency(input.ownerId, input.idempotencyKey);
      if (existing) {
        if (
          existing.customer_ref !== input.customerRef ||
          existing.plan_code !== input.planCode ||
          existing.amount_minor !== input.amountMinor
        ) {
          throw new PayConflictError("Idempotency key was reused for a different order");
        }
        this.sqlite.exec("COMMIT;");
        return existing;
      }
      // A new HTTP idempotency key cannot bypass an outstanding checkout.
      // Scope to the same owner and plan; a caller-controlled reference cannot bypass it.
      const unresolved = this.sqlite
        .prepare(
          "SELECT id FROM pay_orders WHERE owner_id=? AND plan_code=? AND status IN ('created','pending') LIMIT 1"
        )
        .get(input.ownerId, input.planCode);
      if (unresolved)
        throw new PayConflictError("PAYMENT_OUTSTANDING: reconcile the original order");
      const timestamp = new Date().toISOString();
      const id = randomUUID();
      this.sqlite
        .prepare(
          `INSERT INTO pay_orders
         (id, owner_id, customer_ref, plan_code, amount_minor, currency, idempotency_key,
          status, provider_payment_id, confirmation_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'RUB', ?, 'created', NULL, NULL, ?, ?)`
        )
        .run(
          id,
          input.ownerId,
          input.customerRef,
          input.planCode,
          input.amountMinor,
          input.idempotencyKey,
          timestamp,
          timestamp
        );
      if (input.fulfillmentSnapshot !== undefined)
        this.sqlite
          .prepare(
            "INSERT INTO kosmora_pay_offers(order_id,owner_id,snapshot_json,created_at) VALUES(?,?,?,?)"
          )
          .run(id, input.ownerId, input.fulfillmentSnapshot, timestamp);
      const created = this.getOrder(input.ownerId, id);
      if (!created) throw new Error("Failed to persist payment order");
      this.sqlite.exec("COMMIT;");
      return created;
    } catch (error) {
      this.sqlite.exec("ROLLBACK;");
      throw error;
    }
  }

  attachProviderPayment(
    ownerId: string,
    id: string,
    providerId: string,
    confirmationUrl: string
  ): PayOrder {
    assertText(providerId, 128, "provider payment identifier");
    if (
      confirmationUrl.length > 2048 ||
      !confirmationUrl.startsWith("https://") ||
      new URL(confirmationUrl).username !== "" ||
      new URL(confirmationUrl).password !== "" ||
      new URL(confirmationUrl).port !== "" ||
      !new URL(confirmationUrl).hostname.includes(".")
    )
      throw new Error("Invalid secure checkout URL");

    this.sqlite.exec("BEGIN IMMEDIATE;");
    try {
      const order = this.getOrder(ownerId, id);
      if (!order) throw new PayConflictError("Order not found");
      if (order.provider_payment_id) {
        if (order.provider_payment_id !== providerId) {
          throw new PayConflictError("Order already bound to another payment");
        }
        this.sqlite.exec("COMMIT;");
        return order;
      }
      if (order.status !== "created") throw new PayConflictError("Invalid order state");
      const timestamp = new Date().toISOString();
      this.sqlite
        .prepare(
          `UPDATE pay_orders SET provider_payment_id = ?, confirmation_url = ?,
         status = 'pending', updated_at = ?
         WHERE id = ? AND owner_id = ? AND provider_payment_id IS NULL AND status = 'created'`
        )
        .run(providerId, confirmationUrl, timestamp, id, ownerId);
      this.sqlite
        .prepare(
          `INSERT INTO pay_order_events
         (id, order_id, owner_id, status, source, created_at)
         VALUES (?, ?, ?, 'pending', 'provider.create', ?)`
        )
        .run(randomUUID(), id, ownerId, timestamp);
      const updated = this.getOrder(ownerId, id);
      if (!updated) throw new Error("Order vanished");
      this.sqlite.exec("COMMIT;");
      return updated;
    } catch (error) {
      this.sqlite.exec("ROLLBACK;");
      throw error;
    }
  }

  applyVerifiedStatus(
    ownerId: string,
    id: string,
    remote: {
      id: string;
      status: "pending" | "succeeded" | "canceled";
      paid: boolean;
      amountMinor: number;
      currency: string;
    }
  ): PayOrder {
    this.sqlite.exec("BEGIN IMMEDIATE;");
    try {
      this.assertWritable(ownerId);
      const order = this.getOrder(ownerId, id);
      if (!order || !order.provider_payment_id) throw new PayConflictError("Unbound payment order");
      if (
        order.provider_payment_id !== remote.id ||
        !["pending", "succeeded", "canceled"].includes(remote.status) ||
        typeof remote.paid !== "boolean" ||
        !Number.isSafeInteger(remote.amountMinor) ||
        order.amount_minor !== remote.amountMinor ||
        order.currency !== remote.currency ||
        (remote.status === "succeeded" && remote.paid !== true) ||
        (remote.status !== "succeeded" && remote.paid !== false)
      )
        throw new PayConflictError("Provider payment evidence does not match order");

      if (order.status === "succeeded" || order.status === "canceled") {
        if (order.status !== remote.status && remote.status !== "pending") {
          throw new PayConflictError(
            "Terminal payment status conflict: manual investigation required"
          );
        }
        this.sqlite.exec("COMMIT;");
        return order;
      }
      if (order.status !== remote.status) {
        const timestamp = new Date().toISOString();
        this.sqlite
          .prepare("UPDATE pay_orders SET status = ?, updated_at = ? WHERE id = ? AND owner_id = ?")
          .run(remote.status, timestamp, id, ownerId);
        this.sqlite
          .prepare(
            `INSERT INTO pay_order_events
           (id, order_id, owner_id, status, source, created_at)
           VALUES (?, ?, ?, ?, 'provider.verified_read', ?)`
          )
          .run(randomUUID(), id, ownerId, remote.status, timestamp);
      }
      const updated = this.getOrder(ownerId, id);
      if (!updated) throw new Error("Order vanished");
      this.sqlite.exec("COMMIT;");
      return updated;
    } catch (error) {
      this.sqlite.exec("ROLLBACK;");
      throw error;
    }
  }

  /** Cancel only a local order whose provider dispatch was never admitted. */
  cancelUndispatched(ownerId: string, id: string): PayOrder {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.assertWritable(ownerId);
      const order = this.getOrder(ownerId, id);
      if (!order) throw new PayConflictError("PAYMENT_CANCEL_UNAVAILABLE");
      if (order.status === "canceled") {
        this.sqlite.exec("COMMIT");
        return order;
      }
      if (
        order.status !== "created" ||
        order.provider_payment_id ||
        this.sqlite.prepare("SELECT 1 FROM pay_order_dispatches WHERE order_id=?").get(id)
      )
        throw new PayConflictError("PAYMENT_CANCEL_REQUIRES_PROVIDER_RECONCILIATION");
      const at = new Date().toISOString();
      this.sqlite
        .prepare("UPDATE pay_orders SET status='canceled',updated_at=? WHERE id=? AND owner_id=?")
        .run(at, id, ownerId);
      this.sqlite
        .prepare(
          "INSERT INTO pay_order_events(id,order_id,owner_id,status,source,created_at) VALUES(?,?,?,'canceled','owner.cancel_undispatched',?)"
        )
        .run(randomUUID(), id, ownerId, at);
      const updated = this.getOrder(ownerId, id)!;
      this.sqlite.exec("COMMIT");
      return updated;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  hasDispatch(ownerId: string, id: string): boolean {
    return Boolean(
      this.sqlite
        .prepare("SELECT 1 FROM pay_order_dispatches WHERE order_id=? AND owner_id=?")
        .get(id, ownerId)
    );
  }

  /** Internal lookup for authenticated provider relay only. */
  findOrderForRelay(id: string): PayOrder | null {
    const row = this.sqlite.prepare("SELECT * FROM pay_orders WHERE id=?").get(id);
    return (row as PayRow | undefined) ?? null;
  }

  /** Never dispatch again: recover a previously admitted create from verified provider metadata. */
  recoverVerifiedPayment(ownerId: string, id: string, remote: RecoveryEvidence): PayOrder {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.assertWritable(ownerId);
      const order = this.getOrder(ownerId, id);
      if (
        !order ||
        remote.orderId !== id ||
        !/^[a-zA-Z0-9-]{1,128}$/u.test(remote.id) ||
        remote.currency !== order.currency ||
        remote.amountMinor !== order.amount_minor ||
        !["pending", "succeeded", "canceled"].includes(remote.status) ||
        remote.paid !== (remote.status === "succeeded") ||
        !this.sqlite
          .prepare("SELECT 1 FROM pay_order_dispatches WHERE order_id=? AND owner_id=?")
          .get(id, ownerId)
      )
        throw new PayConflictError("PAYMENT_RECOVERY_EVIDENCE_MISMATCH");
      if (order.provider_payment_id) {
        if (order.provider_payment_id !== remote.id)
          throw new PayConflictError("PAYMENT_RECOVERY_EVIDENCE_MISMATCH");
        this.sqlite.exec("COMMIT");
        return order;
      }
      if (order.status !== "created")
        throw new PayConflictError("PAYMENT_RECOVERY_EVIDENCE_MISMATCH");
      if (
        this.sqlite.prepare("SELECT 1 FROM pay_orders WHERE provider_payment_id=?").get(remote.id)
      )
        throw new PayConflictError("PAYMENT_RECOVERY_EVIDENCE_MISMATCH");
      // Do not persist an untrusted redirect; a recovered pending payment can be verified later.
      const at = new Date().toISOString();
      this.sqlite
        .prepare(
          "UPDATE pay_orders SET provider_payment_id=?,status=?,updated_at=? WHERE id=? AND owner_id=?"
        )
        .run(remote.id, remote.status, at, id, ownerId);
      this.sqlite
        .prepare(
          "INSERT INTO pay_order_events(id,order_id,owner_id,status,source,created_at) VALUES(?,?,?,?,'provider.verified_read',?)"
        )
        .run(randomUUID(), id, ownerId, remote.status, at);
      const updated = this.getOrder(ownerId, id)!;
      this.sqlite.exec("COMMIT");
      return updated;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  /** Append only verified succeeded refund evidence, not a refund execution. */
  recordVerifiedRefund(ownerId: string, id: string, remote: RefundEvidence): void {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.assertWritable(ownerId);
      const order = this.getOrder(ownerId, id);
      if (
        !order ||
        order.status !== "succeeded" ||
        !order.provider_payment_id ||
        remote.paymentId !== order.provider_payment_id ||
        remote.currency !== order.currency ||
        remote.status !== "succeeded" ||
        !/^[a-zA-Z0-9-]{1,128}$/u.test(remote.id) ||
        !Number.isSafeInteger(remote.amountMinor) ||
        remote.amountMinor < 1 ||
        remote.amountMinor > order.amount_minor ||
        !this.sqlite
          .prepare(
            "SELECT 1 FROM pay_order_events WHERE order_id=? AND owner_id=? AND status='succeeded' AND source='provider.verified_read'"
          )
          .get(id, ownerId)
      )
        throw new PayConflictError("REFUND_EVIDENCE_MISMATCH");
      const prior = this.sqlite
        .prepare("SELECT * FROM kosmora_verified_refunds WHERE provider_refund_id=?")
        .get(remote.id);
      if (prior) {
        if (
          prior.order_id !== id ||
          prior.owner_id !== ownerId ||
          prior.amount_minor !== remote.amountMinor
        )
          throw new PayConflictError("REFUND_EVIDENCE_MISMATCH");
        this.sqlite.exec("COMMIT");
        return;
      }
      const total = Number(
        this.sqlite
          .prepare(
            "SELECT COALESCE(SUM(amount_minor),0) n FROM kosmora_verified_refunds WHERE order_id=?"
          )
          .get(id)?.n
      );
      if (total + remote.amountMinor > order.amount_minor)
        throw new PayConflictError("REFUND_TOTAL_EXCEEDS_PAYMENT");
      this.sqlite
        .prepare(
          "INSERT INTO kosmora_verified_refunds(provider_refund_id,order_id,owner_id,amount_minor,created_at) VALUES(?,?,?,?,?)"
        )
        .run(remote.id, id, ownerId, remote.amountMinor, new Date().toISOString());
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  reconciliation(ownerId: string) {
    const row = this.sqlite
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM pay_orders p JOIN pay_order_dispatches d ON d.order_id=p.id
            WHERE p.owner_id=? AND p.status='created' AND p.provider_payment_id IS NULL) uncertain_creates,
          (SELECT COUNT(*) FROM pay_orders p JOIN kosmora_pay_offers o ON o.order_id=p.id
            WHERE p.owner_id=? AND p.status='succeeded'
            AND NOT EXISTS (SELECT 1 FROM kosmora_pay_fulfillments f WHERE f.order_id=p.id)) unfulfilled_paid,
          (SELECT COALESCE(SUM(amount_minor),0) FROM kosmora_verified_refunds WHERE owner_id=?) verified_refund_minor`
      )
      .get(ownerId, ownerId, ownerId);
    return { ...row, currency: "RUB", complete_provider_reconciliation: false };
  }

  listOrders(ownerId: string, limit = 50): PayOrder[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("Invalid payment page limit");
    }
    return this.sqlite
      .prepare(
        "SELECT * FROM pay_orders WHERE owner_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?"
      )
      .all(ownerId, limit) as unknown as PayOrder[];
  }

  summary(ownerId: string): PaySummary {
    const row = this.sqlite
      .prepare(
        `SELECT COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN status IN ('created', 'pending') THEN 1 ELSE 0 END), 0) AS awaiting,
       COALESCE(SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END), 0) AS successes,
       COALESCE(SUM(CASE WHEN status = 'canceled' THEN 1 ELSE 0 END), 0) AS canceled,
       COALESCE(SUM(CASE WHEN status = 'succeeded' THEN amount_minor ELSE 0 END), 0) AS gross
       FROM pay_orders WHERE owner_id = ?`
      )
      .get(ownerId) as {
      total: number;
      awaiting: number;
      successes: number;
      canceled: number;
      gross: number;
    };
    return {
      currency: "RUB",
      orders_total: row.total,
      awaiting_payment: row.awaiting,
      succeeded_count: row.successes,
      canceled_count: row.canceled,
      succeeded_gross_minor: row.gross
    };
  }
}
