import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import { PayConflictError, type PayStore } from "@cosmora/db";
import type { PayGateway } from "./pay-gateway.js";
import type { PayFulfillment } from "./pay-fulfillment.js";

export interface PayRouteOptions {
  store: PayStore;
  gateway?: PayGateway;
  plans: Record<string, number>;
  identityFor: (request: FastifyRequest) => IdentityContext;
  stopped?: () => boolean;
  fulfillment?: PayFulfillment;
  relayKey?: string;
}

export function parsePayRelayKey(raw: string | undefined): string | undefined {
  if (raw !== undefined && !/^[a-f0-9]{64}$/u.test(raw)) throw Error("INVALID_PAY_RELAY_KEY");
  return raw;
}

type PayRelay = { order_id: string; payment_id: string; sent_at: string };
export function payRelaySignature(body: PayRelay, key: string): string {
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(JSON.stringify(["kosmora.pay-relay.v1", body.order_id, body.payment_id, body.sent_at]))
    .digest("hex");
}

const errorBody = (requestId: string, code: string, message: string, retryable = false) => ({
  error: { code, message, request_id: requestId, retryable }
});

export function registerPayRoutes(app: FastifyInstance, options: PayRouteOptions): void {
  const { store, gateway, plans, identityFor } = options;
  let closing = false;
  const active = new Set<Promise<unknown>>();
  const admitted = <T>(fn: () => Promise<T>): Promise<T> => {
    if (closing) return Promise.reject(new PayConflictError("PAY_CLOSING"));
    const run = fn();
    active.add(run);
    void run.finally(() => active.delete(run)).catch(() => {});
    return run;
  };
  app.addHook("preClose", async () => {
    closing = true;
    await Promise.allSettled([...active]);
  });
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.routeOptions.url?.startsWith("/api/v1/pay/"))
      reply
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff");
    return payload;
  });
  app.get("/api/v1/pay/status", () => ({
    configured: Boolean(gateway),
    checkout_enabled: Boolean(gateway) && !closing && !options.stopped?.(),
    uncertain_creation_retry: "manual_reconciliation",
    automatic_subscriptions: false
  }));

  app.get("/api/v1/pay/plans", () => ({
    currency: "RUB",
    automatic_subscriptions: false,
    checkout_enabled: Boolean(gateway) && !closing && !options.stopped?.(),
    items: Object.entries(plans)
      .filter(
        ([code, price]) =>
          /^[a-zA-Z0-9_-]{1,64}$/u.test(code) &&
          Number.isSafeInteger(price) &&
          price >= 100 &&
          price <= 100_000_000
      )
      .map(([plan_code, amount_minor]) => ({ plan_code, amount_minor }))
  }));

  app.get("/api/v1/pay/summary", (request) => store.summary(identityFor(request).owner_id));
  app.get("/api/v1/pay/reconciliation", (request) =>
    store.reconciliation(identityFor(request).owner_id)
  );
  app.get(
    "/api/v1/pay/subscription",
    (request) =>
      options.fulfillment?.subscription(identityFor(request).owner_id) ?? {
        renewal_mode: "manual",
        automatic_renewal: false,
        cancellation_required: false,
        terms: []
      }
  );

  app.get<{ Querystring: { limit?: number } }>(
    "/api/v1/pay/orders",
    {
      schema: {
        querystring: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
          additionalProperties: false
        }
      }
    },
    (request) => ({
      items: store
        .listOrders(identityFor(request).owner_id, request.query.limit ?? 50)
        .map((order) => ({
          ...order,
          fulfillment: options.fulfillment?.status(order.owner_id, order.id) ?? "not_configured"
        }))
    })
  );

  app.post<{ Body: { customer_ref: string; plan_code: string } }>(
    "/api/v1/pay/checkout",
    {
      schema: {
        body: {
          type: "object",
          required: ["customer_ref", "plan_code"],
          additionalProperties: false,
          properties: {
            customer_ref: {
              type: "string",
              minLength: 1,
              maxLength: 128,
              pattern: "^[a-zA-Z0-9:_-]+$"
            },
            plan_code: { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-zA-Z0-9_-]+$" }
          }
        }
      }
    },
    async (request, reply) =>
      admitted(async () => {
        if (!gateway) {
          return reply
            .code(503)
            .send(
              errorBody(
                request.id,
                "PAY_PROVIDER_UNAVAILABLE",
                "Payment provider is not configured; no charge was attempted",
                true
              )
            );
        }
        if (options.stopped?.())
          return reply.code(409).send(errorBody(request.id, "CONFLICT", "Payments are stopped"));
        const rawIdempotency = request.headers["idempotency-key"];
        if (typeof rawIdempotency !== "string" || !/^[a-zA-Z0-9_-]{12,64}$/.test(rawIdempotency)) {
          return reply
            .code(400)
            .send(
              errorBody(
                request.id,
                "VALIDATION_ERROR",
                "An Idempotency-Key of 12 to 64 characters is required"
              )
            );
        }
        const identity = identityFor(request);
        if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
          return reply.code(403).send(errorBody(request.id, "OWNER_REQUIRED", "Owner required"));
        const existing = store.getByIdempotency(identity.owner_id, rawIdempotency);
        const planPrice = existing
          ? existing.amount_minor
          : Object.hasOwn(plans, request.body.plan_code)
            ? plans[request.body.plan_code]
            : undefined;
        if (
          typeof planPrice !== "number" ||
          !Number.isSafeInteger(planPrice) ||
          planPrice < 100 ||
          planPrice > 100_000_000
        ) {
          return reply
            .code(400)
            .send(errorBody(request.id, "VALIDATION_ERROR", "Plan is not configured"));
        }
        let order;
        try {
          const frozen = existing
            ? undefined
            : options.fulfillment?.snapshot(request.body.plan_code, planPrice);
          if (!existing && options.fulfillment && !frozen)
            throw new PayConflictError("FULFILLMENT_OFFER_UNAVAILABLE");
          order = store.createOrder({
            ownerId: identity.owner_id,
            customerRef: request.body.customer_ref,
            planCode: request.body.plan_code,
            amountMinor: planPrice,
            idempotencyKey: rawIdempotency,
            ...(frozen ? { fulfillmentSnapshot: frozen } : {})
          });
          if (!order.provider_payment_id && order.status === "created") {
            if (!store.claimDispatch(identity.owner_id, order.id))
              throw new PayConflictError(
                "PAYMENT_CREATE_UNCERTAIN: reconcile the original payment before any further creation"
              );
            // Stable provider UUID plus durable one-time local admission. No replay after timeout/restart.
            const remote = await gateway.createPayment({
              orderId: order.id,
              amountMinor: order.amount_minor
            });
            if (
              remote.currency !== order.currency ||
              remote.amountMinor !== order.amount_minor ||
              remote.status !== "pending" ||
              remote.paid ||
              !remote.confirmationUrl
            ) {
              throw new PayConflictError("Provider returned invalid checkout evidence");
            }
            order = store.attachProviderPayment(
              identity.owner_id,
              order.id,
              remote.id,
              remote.confirmationUrl
            );
          }
        } catch (error) {
          if (error instanceof PayConflictError) {
            return reply.code(409).send(errorBody(request.id, "CONFLICT", error.message));
          }
          request.log.error({ requestId: request.id }, "Payment creation failed");
          return reply
            .code(502)
            .send(
              errorBody(
                request.id,
                "PROVIDER_ERROR",
                "Payment creation outcome is uncertain; manual reconciliation is required",
                false
              )
            );
        }
        return order;
      })
  );

  // All recovery paths only read the provider; the original create is never replayed.
  const recover = async (owner: string, id: string, paymentId: string) => {
    store.assertWritable(owner);
    const order = store.getOrder(owner, id);
    if (
      !gateway ||
      !order ||
      (order.provider_payment_id && order.provider_payment_id !== paymentId) ||
      (!order.provider_payment_id &&
        (order.status !== "created" || !store.hasDispatch(owner, id)))
    )
      throw new PayConflictError("PAYMENT_RECOVERY_UNAVAILABLE");
    const remote = await gateway.getPayment(paymentId);
    if (remote.id !== paymentId) throw new PayConflictError("PAYMENT_RECOVERY_EVIDENCE_MISMATCH");
    const bound = order.provider_payment_id
      ? order
      : store.recoverVerifiedPayment(owner, id, remote);
    const verified = store.applyVerifiedStatus(owner, bound.id, remote);
    if (verified.status === "succeeded" && remote.status === "succeeded" && remote.paid)
      options.fulfillment?.settle(owner, id);
    return verified;
  };
  const providerId = { type: "string", pattern: "^[a-zA-Z0-9-]{1,128}$" };
  const orderParams = {
    type: "object",
    required: ["orderId"],
    properties: { orderId: { type: "string", minLength: 1, maxLength: 64 } },
    additionalProperties: false
  };
  app.post<{ Params: { orderId: string } }>(
    "/api/v1/pay/orders/:orderId/cancel-undispatched",
    { schema: { params: orderParams } },
    (request, reply) => {
      const identity = identityFor(request);
      if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
        return reply.code(403).send(errorBody(request.id, "OWNER_REQUIRED", "Owner required"));
      try {
        return store.cancelUndispatched(identity.owner_id, request.params.orderId);
      } catch (error) {
        if (!(error instanceof PayConflictError)) throw error;
        return reply.code(409).send(errorBody(request.id, "CONFLICT", error.message));
      }
    }
  );
  app.post<{ Params: { orderId: string }; Body: { payment_id: string } }>(
    "/api/v1/pay/orders/:orderId/recover",
    {
      schema: {
        params: orderParams,
        body: {
          type: "object",
          required: ["payment_id"],
          properties: { payment_id: providerId },
          additionalProperties: false
        }
      }
    },
    async (request, reply) =>
      admitted(async () => {
        const identity = identityFor(request);
        if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
          return reply.code(403).send(errorBody(request.id, "OWNER_REQUIRED", "Owner required"));
        try {
          return await recover(identity.owner_id, request.params.orderId, request.body.payment_id);
        } catch (error) {
          return reply
            .code(error instanceof PayConflictError ? 409 : 502)
            .send(
              errorBody(request.id, "PAYMENT_RECOVERY_FAILED", "Payment recovery needs review")
            );
        }
      })
  );
  app.post<{ Params: { orderId: string }; Body: { refund_id: string } }>(
    "/api/v1/pay/orders/:orderId/refund-verify",
    {
      schema: {
        params: orderParams,
        body: {
          type: "object",
          required: ["refund_id"],
          properties: { refund_id: providerId },
          additionalProperties: false
        }
      }
    },
    async (request, reply) =>
      admitted(async () => {
        const identity = identityFor(request);
        if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
          return reply.code(403).send(errorBody(request.id, "OWNER_REQUIRED", "Owner required"));
        try {
          store.assertWritable(identity.owner_id);
          const order = store.getOrder(identity.owner_id, request.params.orderId);
          if (!gateway?.getRefund || !order || order.status !== "succeeded")
            throw new PayConflictError("REFUND_VERIFICATION_UNAVAILABLE");
          const evidence = await gateway.getRefund(request.body.refund_id);
          if (evidence.id !== request.body.refund_id)
            throw new PayConflictError("REFUND_EVIDENCE_MISMATCH");
          store.recordVerifiedRefund(identity.owner_id, order.id, evidence);
          return { verified: true, executed: false, entitlement_adjustment: "manual_review" };
        } catch (error) {
          return reply
            .code(error instanceof PayConflictError ? 409 : 502)
            .send(
              errorBody(
                request.id,
                "REFUND_VERIFICATION_FAILED",
                "Refund verification needs review"
              )
            );
        }
      })
  );
  app.post<{ Body: PayRelay }>(
    "/api/v1/pay/relay",
    {
      bodyLimit: 2048,
      schema: {
        body: {
          type: "object",
          required: ["order_id", "payment_id", "sent_at"],
          properties: {
            order_id: { type: "string", pattern: "^[a-f0-9-]{36}$" },
            payment_id: providerId,
            sent_at: { type: "string", minLength: 24, maxLength: 24 }
          },
          additionalProperties: false
        }
      }
    },
    async (request, reply) =>
      admitted(async () => {
        const signature = request.headers["x-kosmora-pay-signature"];
        const body = request.body;
        const at = Date.parse(body.sent_at);
        if (
          !options.relayKey ||
          !gateway ||
          typeof signature !== "string" ||
          !/^[a-f0-9]{64}$/u.test(signature) ||
          !Number.isFinite(at) ||
          new Date(at).toISOString() !== body.sent_at ||
          Math.abs(Date.now() - at) > 300000 ||
          !timingSafeEqual(
            Buffer.from(signature, "hex"),
            Buffer.from(payRelaySignature(body, options.relayKey), "hex")
          )
        )
          return reply.code(403).send({ accepted: false });
        const order = store.findOrderForRelay(body.order_id);
        if (!order) return reply.code(409).send({ accepted: false });
        try {
          await recover(order.owner_id, order.id, body.payment_id);
          return { accepted: true };
        } catch (error) {
          return reply
            .code(error instanceof PayConflictError ? 409 : 502)
            .send({ accepted: false });
        }
      })
  );

  app.post<{ Params: { orderId: string } }>(
    "/api/v1/pay/orders/:orderId/verify",
    {
      schema: {
        params: {
          type: "object",
          required: ["orderId"],
          properties: { orderId: { type: "string", minLength: 1, maxLength: 64 } },
          additionalProperties: false
        }
      }
    },
    async (request, reply) =>
      admitted(async () => {
        const identity = identityFor(request);
        if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
          return reply.code(403).send(errorBody(request.id, "OWNER_REQUIRED", "Owner required"));
        try {
          store.assertWritable(identity.owner_id);
        } catch {
          return reply.code(423).send(errorBody(request.id, "CONFLICT", "OWNER_DATA_FENCED"));
        }
        const order = store.getOrder(identity.owner_id, request.params.orderId);
        if (!order)
          return reply
            .code(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Payment order not found"));
        if (!gateway || !order.provider_payment_id) {
          return reply
            .code(503)
            .send(
              errorBody(
                request.id,
                "PAY_PROVIDER_UNAVAILABLE",
                "Verified provider status is not available",
                true
              )
            );
        }
        try {
          // Only a fresh, authenticated server-to-server provider GET can mark a payment paid.
          const remote = await gateway.getPayment(order.provider_payment_id);
          const verified = store.applyVerifiedStatus(identity.owner_id, order.id, remote);
          if (verified.status === "succeeded" && remote.status === "succeeded" && remote.paid)
            options.fulfillment?.settle(identity.owner_id, order.id);
          return {
            ...verified,
            fulfillment:
              options.fulfillment?.status(identity.owner_id, order.id) ?? "not_configured"
          };
        } catch (error) {
          if (error instanceof PayConflictError) {
            return reply.code(409).send(errorBody(request.id, "CONFLICT", error.message));
          }
          request.log.error({ requestId: request.id }, "Payment verification failed");
          return reply
            .code(502)
            .send(
              errorBody(
                request.id,
                "PROVIDER_ERROR",
                "Could not verify payment with the provider",
                true
              )
            );
        }
      })
  );
}
