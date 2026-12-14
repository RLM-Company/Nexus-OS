import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import type { IdentityStore } from "@cosmora/db";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import { assertCustomOwnerSession } from "./integrations/custom-connector-session.js";
import { SupportConflict, SupportQueue } from "./support-queue.js";
import { SupportDeliveryOutbox, type SupportDeliveryAdapters } from "./support-delivery-outbox.js";
import {
  SupportChannelIntake,
  type ExternalSupportChannel,
  type RelayEnvelope,
  type SupportRelayKeys
} from "./support-channel-intake.js";

const id = Type.String({ pattern: "^[a-f0-9-]{36}$" });
const params = Type.Object({ id }, { additionalProperties: false });
const pagination = Type.Object(
  {
    before: Type.Optional(id),
    status: Type.Optional(Type.Union([Type.Literal("open"), Type.Literal("closed")])),
    priority: Type.Optional(
      Type.Union([
        Type.Literal("low"),
        Type.Literal("normal"),
        Type.Literal("high"),
        Type.Literal("urgent")
      ])
    ),
    assigned_to: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })),
    unassigned: Type.Optional(Type.Union([Type.Literal("true"), Type.Literal("false")]))
  },
  { additionalProperties: false }
);
const triage = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 1, maximum: 100 }),
    priority: Type.Optional(
      Type.Union([
        Type.Literal("low"),
        Type.Literal("normal"),
        Type.Literal("high"),
        Type.Literal("urgent")
      ])
    ),
    assigned_to: Type.Optional(
      Type.Union([Type.String({ minLength: 1, maxLength: 160 }), Type.Null()])
    )
  },
  { additionalProperties: false, minProperties: 2 }
);
const deliveryReconciliation = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 1 }),
    outcome: Type.Union([Type.Literal("delivered"), Type.Literal("not_delivered")]),
    provider_message_id: Type.Optional(Type.String({ minLength: 1, maxLength: 160 }))
  },
  { additionalProperties: false }
);
const category = Type.Union([
  Type.Literal("technical"),
  Type.Literal("billing"),
  Type.Literal("account"),
  Type.Literal("privacy"),
  Type.Literal("other")
]);
const create = Type.Object(
  {
    client_request_id: Type.String({ pattern: "^[A-Za-z0-9_-]{12,128}$" }),
    subject: Type.String({ minLength: 1, maxLength: 160 }),
    category,
    message: Type.String({ minLength: 1, maxLength: 4000 })
  },
  { additionalProperties: false }
);
const response = {
  expected_version: Type.Integer({ minimum: 1, maximum: 100 }),
  message: Type.String({ minLength: 1, maxLength: 4000 })
};
export function registerSupportRoutes(
  app: FastifyInstance,
  deps: {
    sqlite: DatabaseSync;
    admins: readonly string[];
    deliveryAdapters?: SupportDeliveryAdapters;
    escalationMinutes?: number | null;
    relayKeys?: SupportRelayKeys;
    identityStore?: Pick<IdentityStore, "getSession" | "getActor">;
    identityFor: (request: FastifyRequest) => IdentityContext;
    origin: string;
  }
) {
  const queue = new SupportQueue(deps.sqlite);
  const delivery = new SupportDeliveryOutbox(deps.sqlite, deps.deliveryAdapters ?? {});
  const intake = new SupportChannelIntake(deps.sqlite, deps.relayKeys ?? {});
  const origin = new URL(deps.origin).origin;
  const access = (
    request: FastifyRequest,
    reply: FastifyReply,
    admin: boolean,
    write: boolean,
    action: (owner: string) => unknown
  ) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = deps.identityFor(request);
    if (
      identity.actor_kind !== "owner" ||
      identity.actor_id !== identity.owner_id ||
      identity.assurance === "local" ||
      !queue.active(identity.owner_id) ||
      (write && request.headers.origin !== origin)
    )
      return reply.code(403).send({ error: "SUPPORT_ACCESS_DENIED" });
    if (admin) {
      if (!deps.admins.includes(identity.owner_id))
        return reply.code(403).send({ error: "SUPPORT_ADMIN_REQUIRED" });
      try {
        assertCustomOwnerSession(identity, deps.identityStore);
      } catch {
        return reply.code(403).send({ error: "SUPPORT_ADMIN_MFA_REQUIRED" });
      }
    }
    try {
      return action(identity.owner_id);
    } catch (error) {
      if (!(error instanceof SupportConflict)) throw error;
      const status =
        error.message === "SUPPORT_NOT_FOUND"
          ? 404
          : error.message === "SUPPORT_INVALID_INPUT"
            ? 400
            : 409;
      return reply.code(status).send({ error: error.message });
    }
  };
  const base = "/api/v1/support";
  app.get(base + "/channels", (request, reply) =>
    access(request, reply, false, false, (owner) => ({
      site: { available: true },
      email: {
        ...intake.status(owner, "email"),
        outbound_delivery_configured: Boolean(deps.deliveryAdapters?.email)
      },
      telegram: {
        ...intake.status(owner, "telegram"),
        outbound_delivery_configured: Boolean(deps.deliveryAdapters?.telegram)
      }
    }))
  );
  for (const channel of ["email", "telegram"] as const satisfies ExternalSupportChannel[]) {
    app.post<{ Body: { enabled: boolean } }>(
      base + "/channels/" + channel + "/consent",
      {
        bodyLimit: 1024,
        validatorCompiler: TypeBoxValidatorCompiler,
        schema: { body: Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false }) }
      },
      (request, reply) =>
        access(request, reply, false, true, (owner) => {
          try {
            assertCustomOwnerSession(deps.identityFor(request), deps.identityStore);
          } catch {
            return reply.code(403).send({ error: "SUPPORT_MFA_REQUIRED" });
          }
          return intake.consent(owner, channel, request.body.enabled);
        })
    );
    app.post<{ Body: RelayEnvelope }>(
      base + "/relay/" + channel,
      {
        bodyLimit: 32768,
        validatorCompiler: TypeBoxValidatorCompiler,
        schema: {
          body: Type.Object(
            {
              sender: Type.String({ minLength: 1, maxLength: 254 }),
              event_id: Type.String({ minLength: 1, maxLength: 128 }),
              sent_at: Type.String({ minLength: 24, maxLength: 24 }),
              subject: Type.String({ minLength: 1, maxLength: 160 }),
              message: Type.String({ minLength: 1, maxLength: 4000 })
            },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) => {
        reply.header("Cache-Control", "private, no-store");
        const signature = request.headers["x-kosmora-support-signature"];
        try {
          if (typeof signature !== "string") throw new SupportConflict("SUPPORT_CHANNEL_DENIED");
          return intake.ingest(channel, request.body, signature);
        } catch (error) {
          if (!(error instanceof SupportConflict)) throw error;
          return reply.code(403).send({ error: "SUPPORT_CHANNEL_DENIED" });
        }
      }
    );
  }
  app.post<{ Body: Parameters<SupportQueue["create"]>[2] }>(
    base + "/tickets",
    { bodyLimit: 32768, validatorCompiler: TypeBoxValidatorCompiler, schema: { body: create } },
    (request, reply) =>
      access(request, reply, false, true, (owner) => queue.create(owner, "site", request.body))
  );
  app.get("/api/v1/support-admin/notifications", (request, reply) =>
    access(request, reply, true, false, (owner) => queue.adminNotifications(owner))
  );
  app.post<{ Body: { ids: string[] } }>(
    "/api/v1/support-admin/notifications/read",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object(
          {
            ids: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
              minItems: 1,
              maxItems: 100,
              uniqueItems: true
            })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      access(request, reply, true, true, (owner) => {
        try {
          return { marked: queue.markAdminNotifications(owner, request.body.ids) };
        } catch (error) {
          if (!(error instanceof SupportConflict)) throw error;
          const status = error.message === "SUPPORT_NOT_FOUND" ? 404 : 400;
          return reply.code(status).send({ error: error.message });
        }
      })
  );
  app.get<{ Querystring: { threshold_minutes: number } }>(
    "/api/v1/support-admin/operations",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        querystring: Type.Object(
          { threshold_minutes: Type.Integer({ minimum: 1, maximum: 43200 }) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      access(request, reply, true, false, (owner) => ({
        ...queue.operations(owner, request.query.threshold_minutes),
        escalation_threshold_minutes: deps.escalationMinutes ?? null
      }))
  );
  app.get("/api/v1/support-admin/summary", (request, reply) =>
    access(request, reply, true, false, (owner) => queue.summary(owner))
  );
  app.get("/api/v1/support-admin/agents", (request, reply) =>
    access(request, reply, true, false, () => ({
      items: deps.admins.map((id) => ({ id }))
    }))
  );
  app.get("/api/v1/support-admin/deliveries", (request, reply) =>
    access(request, reply, true, false, () => ({
      items: delivery.list(),
      summary: delivery.summary(),
      adapters: {
        email: Boolean(deps.deliveryAdapters?.email),
        telegram: Boolean(deps.deliveryAdapters?.telegram)
      }
    }))
  );
  app.post<{
    Params: { id: string };
    Body: {
      expected_version: number;
      priority?: "low" | "normal" | "high" | "urgent";
      assigned_to?: string | null;
    };
  }>(
    "/api/v1/support-admin/tickets/:id/triage",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: triage }
    },
    (request, reply) =>
      access(request, reply, true, true, (owner) => {
        try {
          const { expected_version, ...changes } = request.body;
          return queue.triage(owner, request.params.id, expected_version, changes, deps.admins);
        } catch (error) {
          if (!(error instanceof SupportConflict)) throw error;
          const status =
            error.message === "SUPPORT_NOT_FOUND"
              ? 404
              : error.message === "SUPPORT_INVALID_INPUT"
                ? 400
                : 409;
          return reply.code(status).send({ error: error.message });
        }
      })
  );
  app.post<{
    Params: { id: string };
    Body: {
      expected_version: number;
      outcome: "delivered" | "not_delivered";
      provider_message_id?: string;
    };
  }>(
    "/api/v1/support-admin/deliveries/:id/reconcile",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: deliveryReconciliation }
    },
    (request, reply) =>
      access(request, reply, true, true, () => {
        try {
          return delivery.reconcile(
            request.params.id,
            request.body.expected_version,
            request.body.outcome,
            request.body.provider_message_id
          );
        } catch (error) {
          const code = error instanceof Error ? error.message : "SUPPORT_DELIVERY_ERROR";
          const status =
            code === "SUPPORT_DELIVERY_NOT_FOUND"
              ? 404
              : code === "SUPPORT_DELIVERY_INVALID_RECONCILIATION"
                ? 400
                : 409;
          return reply.code(status).send({ error: code });
        }
      })
  );
  for (const admin of [false, true]) {
    const prefix = admin ? "/api/v1/support-admin/tickets" : base + "/tickets";
    app.get<{
      Querystring: {
        before?: string;
        status?: "open" | "closed";
        priority?: "low" | "normal" | "high" | "urgent";
        assigned_to?: string;
        unassigned?: "true" | "false";
      };
    }>(
      prefix,
      { validatorCompiler: TypeBoxValidatorCompiler, schema: { querystring: pagination } },
      (request, reply) =>
        access(request, reply, admin, false, (owner) =>
          queue.list(owner, admin, request.query.before, {
            ...(request.query.status ? { status: request.query.status } : {}),
            ...(request.query.priority ? { priority: request.query.priority } : {}),
            ...(request.query.assigned_to ? { assigned_to: request.query.assigned_to } : {}),
            ...(request.query.unassigned === "true" ? { unassigned: true } : {})
          })
        )
    );
    app.get<{ Params: { id: string } }>(
      prefix + "/:id",
      { validatorCompiler: TypeBoxValidatorCompiler, schema: { params } },
      (request, reply) =>
        access(request, reply, admin, false, (owner) => queue.get(owner, request.params.id, admin))
    );
    app.post<{
      Params: { id: string };
      Body: { expected_version: number; message: string; close?: boolean };
    }>(
      prefix + "/:id/reply",
      {
        bodyLimit: 32768,
        validatorCompiler: TypeBoxValidatorCompiler,
        schema: {
          params,
          body: Type.Object(
            admin ? { ...response, close: Type.Optional(Type.Boolean()) } : response,
            { additionalProperties: false }
          )
        }
      },
      (request, reply) =>
        access(request, reply, admin, true, (owner) =>
          queue.respond(
            owner,
            request.params.id,
            request.body.expected_version,
            request.body.message,
            admin,
            request.body.close ?? false
          )
        )
    );
  }
}
