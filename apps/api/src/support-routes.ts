import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import type { IdentityStore } from "@cosmora/db";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import { assertCustomOwnerSession } from "./integrations/custom-connector-session.js";
import { SupportConflict, SupportQueue } from "./support-queue.js";

const id = Type.String({ pattern: "^[a-f0-9-]{36}$" });
const params = Type.Object({ id }, { additionalProperties: false });
const pagination = Type.Object({ before: Type.Optional(id) }, { additionalProperties: false });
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
    identityStore?: Pick<IdentityStore, "getSession" | "getActor">;
    identityFor: (request: FastifyRequest) => IdentityContext;
    origin: string;
  }
) {
  const queue = new SupportQueue(deps.sqlite);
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
    access(request, reply, false, false, () => ({
      site: { available: true },
      email: { available: false, reason: "SUPPORT_MAIL_NOT_CONNECTED" },
      telegram: { available: false, reason: "SUPPORT_TELEGRAM_NOT_CONNECTED" }
    }))
  );
  app.post<{ Body: Parameters<SupportQueue["create"]>[2] }>(
    base + "/tickets",
    { bodyLimit: 32768, validatorCompiler: TypeBoxValidatorCompiler, schema: { body: create } },
    (request, reply) =>
      access(request, reply, false, true, (owner) => queue.create(owner, "site", request.body))
  );
  for (const admin of [false, true]) {
    const prefix = admin ? "/api/v1/support-admin/tickets" : base + "/tickets";
    app.get<{ Querystring: { before?: string } }>(
      prefix,
      { validatorCompiler: TypeBoxValidatorCompiler, schema: { querystring: pagination } },
      (request, reply) =>
        access(request, reply, admin, false, (owner) =>
          queue.list(owner, admin, request.query.before)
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
